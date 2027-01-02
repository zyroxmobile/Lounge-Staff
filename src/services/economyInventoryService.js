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
        throw createError('Inventory database unavailable', ErrorTypes.DATABASE,
            'Your inventory is temporarily unavailable.');
    }
    return pool;
}

function validateIds(guildId, userId) {
    const g = validateDiscordId(guildId, 'guildId');
    const u = validateDiscordId(userId, 'userId');
    if (!g || !u) {
        throw createError('Invalid inventory identifiers', ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.');
    }
    return { guildId: g, userId: u };
}

function resolveItem(itemId) {
    if (typeof itemId !== 'string') {
        throw createError('Invalid item ID', ErrorTypes.VALIDATION, 'The item identifier is invalid.');
    }
    const normalized = itemId.trim().toLowerCase();
    const definition = getItemDefinition(normalized);
    if (!definition) {
        throw createError('Unknown item', ErrorTypes.VALIDATION,
            'That item is not in the current Lounge Staff item catalog.', { itemId: normalized });
    }
    return { itemId: normalized, definition };
}

function validateQuantity(quantity, allowZero = false) {
    if (!Number.isSafeInteger(quantity) || (allowZero ? quantity < 0 : quantity <= 0) || quantity > 1000000) {
        throw createError('Invalid item quantity', ErrorTypes.VALIDATION,
            'Item quantities must be whole numbers within the supported limit.');
    }
    return quantity;
}

function normalizeItemState(rawState, definition) {
    const state = rawState && typeof rawState === 'object' && !Array.isArray(rawState)
        ? { ...rawState }
        : {};

    // Rows created before this equipment-state release have no equipped field.
    // Treat those existing tools as equipped to preserve their previous effects.
    if (definition?.equipmentSlot && typeof state.equipped !== 'boolean') {
        state.equipped = true;
    }

    if (
        definition?.durability !== null &&
        definition?.durability !== undefined &&
        (!Number.isSafeInteger(Number(state.durability)) || Number(state.durability) < 0)
    ) {
        state.durability = definition.durability;
    }

    return state;
}

function defaultItemState(definition) {
    if (!definition?.equipmentSlot) return {};
    return {
        equipped: false,
        durability: Number.isSafeInteger(definition.durability) ? definition.durability : null,
    };
}

function rowsToInventory(rows) {
    const inventory = {};
    for (const row of rows) {
        const quantity = Number(row.quantity);
        if (Number.isSafeInteger(quantity) && quantity > 0) inventory[row.item_id] = quantity;
    }
    return inventory;
}

function rowsToDetails(rows) {
    const details = {};
    for (const row of rows) {
        const definition = getItemDefinition(row.item_id);
        const quantity = Number(row.quantity);
        if (!Number.isSafeInteger(quantity) || quantity <= 0) continue;
        details[row.item_id] = {
            itemId: row.item_id,
            quantity,
            itemState: normalizeItemState(row.item_state, definition),
            definition,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    return details;
}

/**
 * One-time, per-member migration from legacy JSON inventory into economy_inventory.
 * Existing normalized ownership is never overwritten. Invalid legacy payloads
 * are preserved in legacyInventoryMigrationIssues for later review.
 */
export async function getInventory(client, guildId, userId) {
    const ids = validateIds(guildId, userId);
    const pool = getPool(client);
    await ensureEconomyAccount(client, ids.guildId, ids.userId);

    const dbClient = await pool.connect();
    try {
        await dbClient.query('BEGIN');
        await dbClient.query(
            `SELECT guild_id FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1 AND user_id = $2 FOR UPDATE`,
            [ids.guildId, ids.userId]
        );

        const legacy = await dbClient.query(
            `SELECT data FROM ${pgConfig.tables.economy}
             WHERE guild_id = $1 AND user_id = $2 FOR UPDATE`,
            [ids.guildId, ids.userId]
        );

        const legacyInventory = legacy.rows[0]?.data?.inventory;
        if (legacyInventory !== undefined && legacyInventory !== null) {
            const migrationIssues = {};
            if (legacyInventory && typeof legacyInventory === 'object' && !Array.isArray(legacyInventory)) {
                for (const [rawId, rawQuantity] of Object.entries(legacyInventory)) {
                    const itemId = String(rawId).trim().toLowerCase();
                    const quantity = Number(rawQuantity);
                    if (!/^[a-z0-9_-]{1,64}$/.test(itemId) ||
                        !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 1000000) {
                        migrationIssues[String(rawId)] = {
                            originalValue: rawQuantity,
                            reason: 'Invalid legacy item ID or quantity; retained for review.',
                        };
                        continue;
                    }

                    const definition = getItemDefinition(itemId);
                    const initialState = defaultItemState(definition);
                    await dbClient.query(
                        `INSERT INTO ${INVENTORY_TABLE}
                            (guild_id, user_id, item_id, quantity, item_state)
                         VALUES ($1, $2, $3, $4, $5::jsonb)
                         ON CONFLICT (guild_id, user_id, item_id)
                        DO UPDATE SET
                            quantity = GREATEST(${INVENTORY_TABLE}.quantity, EXCLUDED.quantity),
                            updated_at = CURRENT_TIMESTAMP`,
                        [ids.guildId, ids.userId, itemId, quantity, JSON.stringify(initialState)]
                    );
                }
            } else {
                migrationIssues.__legacy_payload = {
                    originalValue: legacyInventory,
                    reason: 'Legacy inventory was not an object; retained for review.',
                };
            }

            await dbClient.query(
                `UPDATE ${pgConfig.tables.economy}
                 SET data =
                     (COALESCE(data, '{}'::jsonb) - 'inventory') ||
                     CASE WHEN $3::jsonb = '{}'::jsonb THEN '{}'::jsonb
                          ELSE jsonb_build_object('legacyInventoryMigrationIssues', $3::jsonb)
                     END,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE guild_id = $1 AND user_id = $2`,
                [ids.guildId, ids.userId, JSON.stringify(migrationIssues)]
            );
        }

        await dbClient.query('COMMIT');
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }

    const result = await pool.query(
        `SELECT item_id, quantity
         FROM ${INVENTORY_TABLE}
         WHERE guild_id = $1 AND user_id = $2 AND quantity > 0
         ORDER BY item_id`,
        [ids.guildId, ids.userId]
    );
    return rowsToInventory(result.rows);
}

export async function getInventoryForUpdate(dbClient, guildId, userId) {
    const result = await dbClient.query(
        `SELECT item_id, quantity
         FROM ${INVENTORY_TABLE}
         WHERE guild_id = $1 AND user_id = $2
         ORDER BY item_id FOR UPDATE`,
        [guildId, userId]
    );
    return rowsToInventory(result.rows);
}

export async function getInventoryDetails(client, guildId, userId) {
    const ids = validateIds(guildId, userId);
    await getInventory(client, ids.guildId, ids.userId);
    const result = await getPool(client).query(
        `SELECT item_id, quantity, item_state, created_at, updated_at
         FROM ${INVENTORY_TABLE}
         WHERE guild_id = $1 AND user_id = $2 AND quantity > 0
         ORDER BY item_id`,
        [ids.guildId, ids.userId]
    );
    return rowsToDetails(result.rows);
}

export async function getInventoryDetailsForUpdate(dbClient, guildId, userId) {
    const result = await dbClient.query(
        `SELECT item_id, quantity, item_state, created_at, updated_at
         FROM ${INVENTORY_TABLE}
         WHERE guild_id = $1 AND user_id = $2
         ORDER BY item_id FOR UPDATE`,
        [guildId, userId]
    );
    return rowsToDetails(result.rows);
}

/**
 * Atomic quantity changes inside an already-open transaction.
 * Each row is { itemId, quantityDelta }; negative deltas consume ownership.
 */
export async function applyInventoryChangesInTransaction(dbClient, guildId, userId, changes) {
    if (!Array.isArray(changes) || changes.length === 0) return getInventoryForUpdate(dbClient, guildId, userId);
    if (changes.length > 25) {
        throw createError('Too many inventory changes', ErrorTypes.VALIDATION,
            'An operation cannot change more than 25 item stacks at once.');
    }

    const totals = new Map();
    for (const change of changes) {
        const { itemId, definition } = resolveItem(change?.itemId);
        const delta = change?.quantityDelta;
        if (!Number.isSafeInteger(delta) || delta === 0) {
            throw createError('Invalid inventory delta', ErrorTypes.VALIDATION,
                'Inventory changes must use non-zero whole numbers.');
        }
        totals.set(itemId, (totals.get(itemId) || 0) + delta);
        if (!definition.stackable && Math.abs(totals.get(itemId)) > 1) {
            throw createError('Item is not stackable', ErrorTypes.VALIDATION,
                `${definition.name} cannot be stacked.`);
        }
    }

    const inventory = await getInventoryForUpdate(dbClient, guildId, userId);
    const details = await getInventoryDetailsForUpdate(dbClient, guildId, userId);

    for (const [itemId, delta] of totals.entries()) {
        if (delta === 0) continue;
        const definition = getItemDefinition(itemId);
        const current = Number(inventory[itemId]) || 0;
        const next = current + delta;

        if (next < 0) {
            throw createError('Insufficient item quantity', ErrorTypes.USER_INPUT,
                `You do not own enough **${definition.name}** for this action.`,
                { itemId, current, requested: Math.abs(delta) });
        }
        if (!definition.stackable && next > 1) {
            throw createError('Item is not stackable', ErrorTypes.VALIDATION,
                `You can own only one **${definition.name}**.`);
        }
        if (definition.maxQuantity != null && next > definition.maxQuantity) {
            throw createError('Inventory stack limit reached', ErrorTypes.USER_INPUT,
                `You can hold at most ${definition.maxQuantity} **${definition.name}**.`,
                { itemId, current, next, maximum: definition.maxQuantity });
        }

        if (next === 0) {
            await dbClient.query(
                `DELETE FROM ${INVENTORY_TABLE}
                 WHERE guild_id = $1 AND user_id = $2 AND item_id = $3`,
                [guildId, userId, itemId]
            );
            delete inventory[itemId];
            delete details[itemId];
            continue;
        }

        const state = details[itemId]?.itemState ?? defaultItemState(definition);
        await dbClient.query(
            `INSERT INTO ${INVENTORY_TABLE}
                (guild_id, user_id, item_id, quantity, item_state, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT (guild_id, user_id, item_id)
             DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = CURRENT_TIMESTAMP`,
            [guildId, userId, itemId, next, JSON.stringify(state)]
        );
        inventory[itemId] = next;
        details[itemId] = {
            itemId,
            quantity: next,
            itemState: state,
            definition,
        };
    }
    return inventory;
}

/**
 * Applies item-state patches inside an existing transaction.
 * Each change is { itemId, patch: { equipped?, durability? } }.
 */
export async function applyInventoryStateChangesInTransaction(dbClient, guildId, userId, changes) {
    if (!Array.isArray(changes) || changes.length === 0) return {};
    if (changes.length > 25) {
        throw createError('Too many item-state changes', ErrorTypes.VALIDATION,
            'An operation cannot update more than 25 item states at once.');
    }

    const result = {};
    for (const change of changes) {
        const { itemId, definition } = resolveItem(change?.itemId);
        const row = await dbClient.query(
            `SELECT quantity, item_state
             FROM ${INVENTORY_TABLE}
             WHERE guild_id = $1 AND user_id = $2 AND item_id = $3
             FOR UPDATE`,
            [guildId, userId, itemId]
        );
        if (!row.rows.length || Number(row.rows[0].quantity) <= 0) {
            throw createError('Item not owned', ErrorTypes.USER_INPUT,
                `You do not own **${definition.name}**.`);
        }

        const state = normalizeItemState(row.rows[0].item_state, definition);
        const patch = change.patch;
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
            throw new TypeError('Item-state patch must be an object.');
        }

        if (Object.hasOwn(patch, 'equipped')) {
            if (!definition.equipmentSlot || typeof patch.equipped !== 'boolean') {
                throw createError('Invalid equipment state', ErrorTypes.VALIDATION,
                    `${definition.name} cannot be equipped or unequipped.`);
            }
            state.equipped = patch.equipped;
        }

        if (Object.hasOwn(patch, 'durability')) {
            const durability = patch.durability;
            if (durability !== null &&
                (!Number.isSafeInteger(durability) || durability < 0 ||
                 durability > (definition.durability ?? Number.MAX_SAFE_INTEGER))) {
                throw createError('Invalid durability', ErrorTypes.VALIDATION,
                    'Equipment durability is outside its allowed range.');
            }
            state.durability = durability;
            if (durability === 0) state.equipped = false;
        }

        await dbClient.query(
            `UPDATE ${INVENTORY_TABLE}
             SET item_state = $4::jsonb, updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2 AND item_id = $3`,
            [guildId, userId, itemId, JSON.stringify(state)]
        );
        result[itemId] = state;
    }
    return result;
}

/**
 * Reduces the durability of one equipped tool. Returns null when no damage
 * applies. Call only inside the activity's existing transaction.
 */
export async function damageEquipmentInTransaction(dbClient, guildId, userId, itemId, amount = 1) {
    const { itemId: id, definition } = resolveItem(itemId);
    if (!definition.equipmentSlot || !Number.isSafeInteger(amount) || amount <= 0) return null;

    const details = await getInventoryDetailsForUpdate(dbClient, guildId, userId);
    const record = details[id];
    if (!record || record.quantity <= 0 || !record.itemState.equipped) return null;

    const durability = record.itemState.durability;
    if (durability === null || durability === undefined) return record.itemState;

    const nextDurability = Math.max(0, Number(durability) - amount);
    const patch = {
        durability: nextDurability,
        ...(nextDurability === 0 ? { equipped: false } : {}),
    };
    return (await applyInventoryStateChangesInTransaction(
        dbClient, guildId, userId, [{ itemId: id, patch }]
    ))[id];
}

/**
 * Equip/unequip an owned tool. Only one item in a given equipment slot may
 * remain equipped. The state change and audit event commit together.
 */
export async function setItemEquipped(
    client,
    { guildId, userId, itemId, equipped, idempotencyKey }
) {
    const ids = validateIds(guildId, userId);
    const { itemId: id, definition } = resolveItem(itemId);

    if (!definition.equipmentSlot || typeof equipped !== 'boolean') {
        throw createError('Item is not equippable', ErrorTypes.USER_INPUT,
            `${definition.name} cannot be equipped.`);
    }
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.length || idempotencyKey.length > 128) {
        throw createError('Invalid request key', ErrorTypes.VALIDATION,
            'This equipment action could not be validated.');
    }

    await ensureEconomyAccount(client, ids.guildId, ids.userId);
    await getInventory(client, ids.guildId, ids.userId);
    const pool = getPool(client);
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');
        await dbClient.query(
            `SELECT guild_id FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1 AND user_id = $2 FOR UPDATE`,
            [ids.guildId, ids.userId]
        );

        const duplicate = await dbClient.query(
            `SELECT id FROM ${LEDGER_TABLE}
             WHERE guild_id = $1 AND idempotency_key = $2 LIMIT 1`,
            [ids.guildId, idempotencyKey]
        );
        if (duplicate.rows.length) {
            const details = await getInventoryDetailsForUpdate(dbClient, ids.guildId, ids.userId);
            await dbClient.query('COMMIT');
            return {
                duplicate: true,
                transactionId: duplicate.rows[0].id,
                itemState: details[id]?.itemState ?? null,
            };
        }

        const current = await getInventoryDetailsForUpdate(dbClient, ids.guildId, ids.userId);
        if (!current[id] || current[id].quantity <= 0) {
            throw createError('Item not owned', ErrorTypes.USER_INPUT,
                `You do not own **${definition.name}**.`);
        }

        // Unequip any other owned tool in the same slot before equipping the new one.
        if (equipped) {
            for (const [otherId, record] of Object.entries(current)) {
                if (otherId === id || record.definition?.equipmentSlot !== definition.equipmentSlot) continue;
                if (record.itemState.equipped) {
                    await applyInventoryStateChangesInTransaction(
                        dbClient, ids.guildId, ids.userId,
                        [{ itemId: otherId, patch: { equipped: false } }]
                    );
                }
            }
        }

        const currentState = current[id].itemState;
        if (equipped && currentState.durability === 0) {
            throw createError('Equipment is broken', ErrorTypes.USER_INPUT,
                `${definition.name} has no durability remaining and cannot be equipped.`);
        }

        const updated = await applyInventoryStateChangesInTransaction(
            dbClient, ids.guildId, ids.userId,
            [{ itemId: id, patch: { equipped } }]
        );

        const ledger = await dbClient.query(
            `INSERT INTO ${LEDGER_TABLE}
                (guild_id, user_id, transaction_type, amount, balance_type,
                 description, idempotency_key)
             VALUES ($1, $2, $3, 1, 'item_state', $4, $5)
             ON CONFLICT (guild_id, idempotency_key)
             WHERE idempotency_key IS NOT NULL
             DO NOTHING
             RETURNING id`,
            [
                ids.guildId,
                ids.userId,
                equipped ? 'item_equip' : 'item_unequip',
                `${equipped ? 'Equipped' : 'Unequipped'} ${definition.name}`,
                idempotencyKey,
            ]
        );

        if (!ledger.rows.length) {
            throw createError('Duplicate equipment request', ErrorTypes.VALIDATION,
                'This equipment action was already processed.');
        }

        await dbClient.query('COMMIT');
        return {
            duplicate: false,
            transactionId: ledger.rows[0].id,
            itemState: updated[id],
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

/** Standalone inventory quantity adjustment with a durable ledger entry. */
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
    const item = resolveItem(itemId);
    if (!Number.isSafeInteger(quantityDelta) || quantityDelta === 0) {
        throw createError('Invalid inventory adjustment', ErrorTypes.VALIDATION,
            'The item quantity change must be a non-zero whole number.');
    }
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.length || idempotencyKey.length > 128) {
        throw createError('Invalid inventory request key', ErrorTypes.VALIDATION,
            'The inventory request could not be validated.');
    }

    await ensureEconomyAccount(client, ids.guildId, ids.userId);
    await getInventory(client, ids.guildId, ids.userId);
    const dbClient = await getPool(client).connect();

    try {
        await dbClient.query('BEGIN');
        await dbClient.query(
            `SELECT guild_id FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1 AND user_id = $2 FOR UPDATE`,
            [ids.guildId, ids.userId]
        );

        const prior = await dbClient.query(
            `SELECT id FROM ${LEDGER_TABLE}
             WHERE guild_id = $1 AND idempotency_key = $2 LIMIT 1`,
            [ids.guildId, idempotencyKey]
        );
        if (prior.rows.length) {
            const inventory = await getInventoryForUpdate(dbClient, ids.guildId, ids.userId);
            await dbClient.query('COMMIT');
            return { duplicate: true, transactionId: prior.rows[0].id, inventory };
        }

        const ledger = await dbClient.query(
            `INSERT INTO ${LEDGER_TABLE}
                (guild_id, user_id, transaction_type, amount, balance_type,
                 description, idempotency_key)
             VALUES ($1, $2, $3, $4, 'item', $5, $6)
             RETURNING id`,
            [ids.guildId, ids.userId, transactionType, Math.abs(quantityDelta),
                description || `${quantityDelta > 0 ? 'Granted' : 'Removed'} ${item.definition.name}`,
                idempotencyKey]
        );

        const inventory = await applyInventoryChangesInTransaction(
            dbClient, ids.guildId, ids.userId,
            [{ itemId: item.itemId, quantityDelta }]
        );

        await dbClient.query('COMMIT');
        return { duplicate: false, transactionId: ledger.rows[0].id, inventory };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export async function getInventoryItem(client, guildId, userId, itemId) {
    const { itemId: id } = resolveItem(itemId);
    const inventory = await getInventory(client, guildId, userId);
    return { itemId: id, quantity: Number(inventory[id]) || 0 };
}

export default {
    getInventory,
    getInventoryForUpdate,
    getInventoryDetails,
    getInventoryDetailsForUpdate,
    applyInventoryChangesInTransaction,
    applyInventoryStateChangesInTransaction,
    damageEquipmentInTransaction,
    setItemEquipped,
    adjustInventory,
    getInventoryItem,
};
