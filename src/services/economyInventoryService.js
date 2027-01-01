import { pgConfig } from '../config/database/postgres.js';
import { validateDiscordId } from '../utils/validation.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import { getItemDefinition } from '../config/economy/itemCatalog.js';
import { ensureEconomyAccount } from './economyAccountService.js';

const INVENTORY_TABLE = pgConfig.tables.economy_inventory;
const ACCOUNT_TABLE = pgConfig.tables.economy_accounts;
const LEDGER_TABLE = pgConfig.tables.economy_transactions;

function getPool(client) {
    const pool = client?.db?.pool;
    if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') {
        throw createError(
            'Economy inventory database unavailable',
            ErrorTypes.DATABASE,
            'Your inventory is temporarily unavailable.'
        );
    }
    return pool;
}

function validateIds(guildId, userId) {
    const validGuildId = validateDiscordId(guildId, 'guildId');
    const validUserId = validateDiscordId(userId, 'userId');
    if (!validGuildId || !validUserId) {
        throw createError(
            'Invalid inventory identifiers',
            ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.'
        );
    }
    return { guildId: validGuildId, userId: validUserId };
}

function validateItemId(itemId) {
    if (typeof itemId !== 'string') {
        throw createError(
            'Invalid item ID',
            ErrorTypes.VALIDATION,
            'The item identifier is invalid.'
        );
    }

    const normalized = itemId.trim().toLowerCase();
    const definition = getItemDefinition(normalized);

    if (!definition) {
        throw createError(
            'Unknown item',
            ErrorTypes.VALIDATION,
            'That item is not in the current Lounge Staff item catalog.',
            { itemId: normalized }
        );
    }

    return { itemId: normalized, definition };
}

function validateQuantity(quantity, allowZero = false) {
    if (
        !Number.isSafeInteger(quantity) ||
        (allowZero ? quantity < 0 : quantity <= 0) ||
        quantity > 1000000
    ) {
        throw createError(
            'Invalid item quantity',
            ErrorTypes.VALIDATION,
            allowZero
                ? 'Item quantity must be a non-negative whole number.'
                : 'Item quantity must be a positive whole number.'
        );
    }
    return quantity;
}

function rowsToInventory(rows) {
    const inventory = {};
    for (const row of rows) {
        const quantity = Number(row.quantity);
        if (Number.isSafeInteger(quantity) && quantity > 0) {
            inventory[row.item_id] = quantity;
        }
    }
    return inventory;
}

/**
 * Reads all positive item quantities for one member.
 * The returned object is keyed by the stable item ID for compatibility
 * with existing command and embed code.
 */
export async function getInventory(client, guildId, userId) {
    const ids = validateIds(guildId, userId);
    const pool = getPool(client);

    // Ensure the account exists before attempting the legacy inventory import.
    await ensureEconomyAccount(client, ids.guildId, ids.userId);

    // One-time, per-member import. Account and legacy metadata row locks make
    // concurrent requests safe. The old JSON field is removed only after all
    // its positive quantities have been copied into normalized ownership.
    const migrationClient = await pool.connect();
    try {
        await migrationClient.query('BEGIN');

        await migrationClient.query(
            `SELECT guild_id
             FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1 AND user_id = $2
             FOR UPDATE`,
            [ids.guildId, ids.userId]
        );

        const legacy = await migrationClient.query(
            `SELECT data
             FROM ${pgConfig.tables.economy}
             WHERE guild_id = $1 AND user_id = $2
             FOR UPDATE`,
            [ids.guildId, ids.userId]
        );

        const legacyInventory = legacy.rows[0]?.data?.inventory;

        if (legacyInventory !== undefined && legacyInventory !== null) {
            const migrationIssues = {};
            const isInventoryObject =
                typeof legacyInventory === 'object' &&
                !Array.isArray(legacyInventory);

            if (isInventoryObject) {
                for (const [legacyItemId, rawQuantity] of Object.entries(legacyInventory)) {
                    const itemId = String(legacyItemId).trim().toLowerCase();
                    const quantity = Number(rawQuantity);

                    if (
                        !/^[a-z0-9_-]{1,64}$/.test(itemId) ||
                        !Number.isSafeInteger(quantity) ||
                        quantity <= 0 ||
                        quantity > 1000000
                    ) {
                        migrationIssues[String(legacyItemId)] = {
                            originalValue: rawQuantity,
                            reason: 'Invalid item ID or quantity; retained for review.',
                        };
                        continue;
                    }

                    await migrationClient.query(
                        `INSERT INTO ${INVENTORY_TABLE}
                            (guild_id, user_id, item_id, quantity, item_state,
                             created_at, updated_at)
                         VALUES ($1, $2, $3, $4, '{}'::jsonb,
                                 CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                         ON CONFLICT (guild_id, user_id, item_id) DO NOTHING`,
                        [ids.guildId, ids.userId, itemId, quantity]
                    );
                }
            } else {
                migrationIssues.__legacy_payload = {
                    originalValue: legacyInventory,
                    reason: 'Legacy inventory was not an object; retained for review.',
                };
            }

            // Preserve malformed legacy entries for review instead of silently
            // discarding them when the old inventory field is removed.
            await migrationClient.query(
                `UPDATE ${pgConfig.tables.economy}
                 SET data =
                       (COALESCE(data, '{}'::jsonb) - 'inventory') ||
                       CASE WHEN $3::jsonb = '{}'::jsonb
                            THEN '{}'::jsonb
                            ELSE jsonb_build_object('legacyInventoryMigrationIssues', $3::jsonb)
                       END,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE guild_id = $1 AND user_id = $2`,
                [ids.guildId, ids.userId, JSON.stringify(migrationIssues)]
            );
        }

        await migrationClient.query('COMMIT');
    } catch (error) {
        await migrationClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        migrationClient.release();
    }

    const result = await pool.query(
        `SELECT item_id, quantity
         FROM ${INVENTORY_TABLE}
         WHERE guild_id = $1
           AND user_id = $2
           AND quantity > 0
         ORDER BY item_id ASC`,
        [ids.guildId, ids.userId]
    );

    return rowsToInventory(result.rows);
}

/**
 * Reads inventory rows while the caller's PostgreSQL transaction is active.
 * The parent account row must already be locked by the caller.
 */
export async function getInventoryForUpdate(dbClient, guildId, userId) {
    const result = await dbClient.query(
        `SELECT item_id, quantity
         FROM ${INVENTORY_TABLE}
         WHERE guild_id = $1 AND user_id = $2
         ORDER BY item_id ASC
         FOR UPDATE`,
        [guildId, userId]
    );

    return rowsToInventory(result.rows);
}

/**
 * Applies item deltas inside an existing PostgreSQL transaction.
 * Each change is { itemId, quantityDelta }. Positive grants, negative consumes.
 */
export async function applyInventoryChangesInTransaction(
    dbClient,
    guildId,
    userId,
    changes
) {
    if (!Array.isArray(changes) || changes.length === 0) return {};

    if (changes.length > 25) {
        throw createError(
            'Too many inventory changes',
            ErrorTypes.VALIDATION,
            'An activity cannot change more than 25 item stacks at once.'
        );
    }

    const totals = new Map();

    for (const change of changes) {
        const { itemId, definition } = validateItemId(change?.itemId);
        const delta = change?.quantityDelta;

        if (!Number.isSafeInteger(delta) || delta === 0) {
            throw createError(
                'Invalid inventory change',
                ErrorTypes.VALIDATION,
                'Inventory changes must use a non-zero whole-number quantity.'
            );
        }

        totals.set(itemId, (totals.get(itemId) || 0) + delta);

        if (!definition.stackable && Math.abs(totals.get(itemId)) > 1) {
            throw createError(
                'Item is not stackable',
                ErrorTypes.VALIDATION,
                `${definition.name} cannot be stacked.`
            );
        }
    }

    const inventory = await getInventoryForUpdate(dbClient, guildId, userId);

    for (const [itemId, delta] of totals.entries()) {
        if (delta === 0) continue;

        const definition = getItemDefinition(itemId);
        const current = Number(inventory[itemId]) || 0;
        const next = current + delta;

        if (next < 0) {
            throw createError(
                'Insufficient item quantity',
                ErrorTypes.USER_INPUT,
                `You do not own enough **${definition.name}** for this action.`,
                { itemId, current, requested: Math.abs(delta) }
            );
        }

        if (!definition.stackable && next > 1) {
            throw createError(
                'Item is not stackable',
                ErrorTypes.VALIDATION,
                `You can own only one **${definition.name}**.`
            );
        }

        if (
            definition.maxQuantity !== null &&
            definition.maxQuantity !== undefined &&
            next > definition.maxQuantity
        ) {
            throw createError(
                'Inventory stack limit reached',
                ErrorTypes.USER_INPUT,
                `You can hold at most ${definition.maxQuantity} **${definition.name}**.`,
                { itemId, current, next, maximum: definition.maxQuantity }
            );
        }

        if (next === 0) {
            await dbClient.query(
                `DELETE FROM ${INVENTORY_TABLE}
                 WHERE guild_id = $1 AND user_id = $2 AND item_id = $3`,
                [guildId, userId, itemId]
            );
            delete inventory[itemId];
            continue;
        }

        await dbClient.query(
            `INSERT INTO ${INVENTORY_TABLE}
                (guild_id, user_id, item_id, quantity, item_state,
                 created_at, updated_at)
             VALUES ($1, $2, $3, $4, '{}'::jsonb,
                     CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT (guild_id, user_id, item_id)
             DO UPDATE SET
                quantity = EXCLUDED.quantity,
                updated_at = CURRENT_TIMESTAMP`,
            [guildId, userId, itemId, next]
        );

        inventory[itemId] = next;
    }

    return inventory;
}

/**
 * Standalone item adjustment with its own transaction and durable ledger entry.
 * Use an activity/purchase transaction instead when an item change is coupled
 * to a Crystal balance movement.
 */
export async function adjustInventory(
    client,
    {
        guildId,
        userId,
        itemId,
        quantityDelta,
        idempotencyKey,
        transactionType = 'inventory_adjustment',
        description = null,
    }
) {
    const ids = validateIds(guildId, userId);
    const item = validateItemId(itemId);
    if (!Number.isSafeInteger(quantityDelta) || quantityDelta === 0) {
        throw createError(
            'Invalid inventory adjustment',
            ErrorTypes.VALIDATION,
            'The item quantity change must be a non-zero whole number.'
        );
    }
    if (
        typeof idempotencyKey !== 'string' ||
        idempotencyKey.length < 1 ||
        idempotencyKey.length > 128
    ) {
        throw createError(
            'Invalid inventory idempotency key',
            ErrorTypes.VALIDATION,
            'The inventory request could not be validated.'
        );
    }

    await ensureEconomyAccount(client, ids.guildId, ids.userId);
    await getInventory(client, ids.guildId, ids.userId);
    const pool = getPool(client);
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        await dbClient.query(
            `SELECT guild_id
             FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1 AND user_id = $2
             FOR UPDATE`,
            [ids.guildId, ids.userId]
        );

        const prior = await dbClient.query(
            `SELECT id
             FROM ${LEDGER_TABLE}
             WHERE guild_id = $1 AND idempotency_key = $2
             LIMIT 1`,
            [ids.guildId, idempotencyKey]
        );

        if (prior.rows.length) {
            const inventory = await getInventoryForUpdate(
                dbClient,
                ids.guildId,
                ids.userId
            );
            await dbClient.query('COMMIT');
            return {
                duplicate: true,
                transactionId: prior.rows[0].id,
                inventory,
            };
        }

        const ledger = await dbClient.query(
            `INSERT INTO ${LEDGER_TABLE}
                (guild_id, user_id, transaction_type, amount,
                 balance_type, description, idempotency_key)
             VALUES ($1, $2, $3, $4, 'item', $5, $6)
             RETURNING id`,
            [
                ids.guildId,
                ids.userId,
                transactionType,
                Math.abs(quantityDelta),
                description || `${quantityDelta > 0 ? 'Granted' : 'Removed'} ${item.definition.name}`,
                idempotencyKey,
            ]
        );

        const inventory = await applyInventoryChangesInTransaction(
            dbClient,
            ids.guildId,
            ids.userId,
            [{ itemId: item.itemId, quantityDelta }]
        );

        await dbClient.query('COMMIT');

        return {
            duplicate: false,
            transactionId: ledger.rows[0].id,
            inventory,
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export async function getInventoryItem(client, guildId, userId, itemId) {
    const { itemId: normalizedItemId } = validateItemId(itemId);
    const inventory = await getInventory(client, guildId, userId);

    return {
        itemId: normalizedItemId,
        quantity: Number(inventory[normalizedItemId]) || 0,
    };
}

export default {
    getInventory,
    getInventoryForUpdate,
    applyInventoryChangesInTransaction,
    adjustInventory,
    getInventoryItem,
};
