import { pgConfig } from '../config/database/postgres.js';
import { validateDiscordId } from '../utils/validation.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import { ensureEconomyAccount } from './economyAccountService.js';

import {
    ensureEconomyMetadataRow,
    readEconomyMetadataForUpdate,
    saveEconomyMetadataInTransaction,
    getEconomyMetadata,
} from './economyMetadataService.js';
import {
    getInventory,
    getInventoryForUpdate,
    getInventoryDetailsForUpdate,
    applyInventoryChangesInTransaction,
    applyInventoryStateChangesInTransaction,
} from './economyInventoryService.js';

const ACCOUNT_TABLE = pgConfig.tables.economy_accounts;
const LEDGER_TABLE = pgConfig.tables.economy_transactions;

function getPool(client) {
    const pool = client?.db?.pool;

    if (!pool || typeof pool.connect !== 'function') {
        throw createError(
            'Database unavailable',
            ErrorTypes.DATABASE,
            'The economy database is currently unavailable.'
        );
    }

    return pool;
}

function validateInput({
    guildId,
    userId,
    idempotencyKey,
    transactionType,
    currencyAmount,
}) {
    const validGuildId = validateDiscordId(guildId, 'guildId');
    const validUserId = validateDiscordId(userId, 'userId');

    if (!validGuildId || !validUserId) {
        throw createError(
            'Invalid economy identifiers',
            ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.'
        );
    }

    if (
        typeof idempotencyKey !== 'string' ||
        !idempotencyKey.length ||
        idempotencyKey.length > 128
    ) {
        throw createError(
            'Invalid idempotency key',
            ErrorTypes.VALIDATION,
            'This activity could not be validated.'
        );
    }

    if (
        typeof transactionType !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(transactionType)
    ) {
        throw createError(
            'Invalid transaction type',
            ErrorTypes.VALIDATION,
            'This activity could not be validated.'
        );
    }

    if (!Number.isSafeInteger(currencyAmount) || currencyAmount < 0) {
        throw createError(
            'Invalid reward',
            ErrorTypes.VALIDATION,
            'The activity reward is invalid.'
        );
    }

    return {
        guildId: validGuildId,
        userId: validUserId,
    };
}

function receiptMap(metadata) {
    return metadata?.eventReceipts &&
        typeof metadata.eventReceipts === 'object'
        ? { ...metadata.eventReceipts }
        : {};
}

function extractLegacyInventoryChanges(metadata, currentInventory) {
    const changes = [];

    if (!Object.prototype.hasOwnProperty.call(metadata, 'inventory')) {
        return changes;
    }

    const desiredInventory = metadata.inventory;

    if (
        !desiredInventory ||
        typeof desiredInventory !== 'object' ||
        Array.isArray(desiredInventory)
    ) {
        throw createError(
            'Invalid inventory metadata',
            ErrorTypes.VALIDATION,
            'The inventory update could not be validated.'
        );
    }

    const itemIds = new Set([
        ...Object.keys(currentInventory || {}),
        ...Object.keys(desiredInventory),
    ]);

    for (const itemId of itemIds) {
        const current = Number(currentInventory?.[itemId]) || 0;
        const raw = desiredInventory[itemId] ?? 0;
        const desired = Number(raw);

        if (!Number.isSafeInteger(desired) || desired < 0) {
            throw createError(
                'Invalid inventory quantity',
                ErrorTypes.VALIDATION,
                'Inventory quantities must be non-negative whole numbers.',
                { itemId, quantity: raw }
            );
        }

        const delta = desired - current;
        if (delta !== 0) changes.push({ itemId, quantityDelta: delta });
    }

    delete metadata.inventory;
    return changes;
}

/**
 * Atomically records an item/activity outcome, its inventory changes,
 * an optional pouch reward, and an idempotency ledger record.
 *
 * A zero-Crystal outcome is recorded as amount=1, balance_type='event'.
 * It does not change the member's Crystal balance.
 */
export async function applyEconomyOutcome(client, options) {
    const {
        guildId,
        userId,
        idempotencyKey,
        transactionType,
        description = null,
        currencyAmount = 0,
        itemRewards = [],
        metadataUpdater,
    } = options || {};

    const ids = validateInput({
        guildId,
        userId,
        idempotencyKey,
        transactionType,
        currencyAmount,
    });

    if (typeof metadataUpdater !== 'function') {
        throw new TypeError('metadataUpdater must be a function.');
    }
    if (!Array.isArray(itemRewards) || itemRewards.length > 25) {
        throw createError(
            'Invalid activity item rewards',
            ErrorTypes.VALIDATION,
            'The activity item reward list is invalid.'
        );
    }

    const pool = getPool(client);

    await ensureEconomyAccount(client, ids.guildId, ids.userId);
    await getInventory(client, ids.guildId, ids.userId);

    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        const accountResult = await dbClient.query(
            `SELECT pouch_balance, bank_balance
             FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1 AND user_id = $2
             FOR UPDATE`,
            [ids.guildId, ids.userId]
        );

        if (!accountResult.rows.length) {
            throw createError(
                'Economy account missing',
                ErrorTypes.DATABASE,
                'Your economy account could not be loaded.'
            );
        }

        await ensureEconomyMetadataRow(
            dbClient,
            ids.guildId,
            ids.userId
        );

        const currentMetadata = await readEconomyMetadataForUpdate(
            dbClient,
            ids.guildId,
            ids.userId
        );
        const currentInventoryDetails = await getInventoryDetailsForUpdate(
            dbClient,
            ids.guildId,
            ids.userId
        );
        const currentInventory = Object.fromEntries(
            Object.entries(currentInventoryDetails).map(([itemId, record]) => [
                itemId, record.quantity
            ])
        );

        const pouchBefore = Number(accountResult.rows[0].pouch_balance);
        const bankBalance = Number(accountResult.rows[0].bank_balance);

        if (
            !Number.isSafeInteger(pouchBefore) ||
            !Number.isSafeInteger(bankBalance)
        ) {
            throw createError(
                'Invalid account balance',
                ErrorTypes.DATABASE,
                'Your account balance requires investigation.'
            );
        }

        const existingResult = await dbClient.query(
            `SELECT id, transaction_type, amount, balance_type,
                    description, created_at
             FROM ${LEDGER_TABLE}
             WHERE guild_id = $1 AND idempotency_key = $2
             LIMIT 1`,
            [ids.guildId, idempotencyKey]
        );

        if (existingResult.rows.length) {
            const existing = existingResult.rows[0];
            const receipts = receiptMap(currentMetadata);

            await dbClient.query('COMMIT');

            return {
                duplicate: true,
                transaction: existing,
                result: receipts[idempotencyKey] || null,
                balances: {
                    pouchBalance: pouchBefore,
                    bankBalance,
                },
            };
        }

        const proposal = await metadataUpdater(
            {
                ...currentMetadata,
                inventory: { ...currentInventory },
            },
            {
                pouchBalance: pouchBefore,
                bankBalance,
            },
            currentInventory,
            currentInventoryDetails
        );

        if (
            !proposal ||
            typeof proposal !== 'object' ||
            !proposal.metadata ||
            typeof proposal.metadata !== 'object'
        ) {
            throw new TypeError(
                'metadataUpdater must return { metadata, result }.'
            );
        }

        if (
            currencyAmount > 0 &&
            pouchBefore + currencyAmount > Number.MAX_SAFE_INTEGER
        ) {
            throw createError(
                'Balance limit exceeded',
                ErrorTypes.VALIDATION,
                'This reward would exceed the supported balance limit.'
            );
        }

        const ledgerAmount = currencyAmount > 0 ? currencyAmount : 1;
        const balanceType = currencyAmount > 0 ? 'pouch' : 'event';

        const ledgerResult = await dbClient.query(
            `INSERT INTO ${LEDGER_TABLE}
                (guild_id, user_id, transaction_type, amount,
                 balance_type, related_user_id, description,
                 idempotency_key)
             VALUES ($1, $2, $3, $4, $5, NULL, $6, $7)
             ON CONFLICT (guild_id, idempotency_key)
             WHERE idempotency_key IS NOT NULL
             DO NOTHING
             RETURNING id, created_at`,
            [
                ids.guildId,
                ids.userId,
                transactionType,
                ledgerAmount,
                balanceType,
                description,
                idempotencyKey,
            ]
        );

        if (!ledgerResult.rows.length) {
            const duplicateResult = await dbClient.query(
                `SELECT id, transaction_type, amount, balance_type,
                        description, created_at
                 FROM ${LEDGER_TABLE}
                 WHERE guild_id = $1 AND idempotency_key = $2
                 LIMIT 1`,
                [ids.guildId, idempotencyKey]
            );

            await dbClient.query('COMMIT');

            return {
                duplicate: true,
                transaction: duplicateResult.rows[0] || null,
                result: receiptMap(currentMetadata)[idempotencyKey] || null,
                balances: {
                    pouchBalance: pouchBefore,
                    bankBalance,
                },
            };
        }

        let pouchBalance = pouchBefore;

        if (currencyAmount > 0) {
            const balanceUpdate = await dbClient.query(
                `UPDATE ${ACCOUNT_TABLE}
                 SET pouch_balance = pouch_balance + $3,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE guild_id = $1 AND user_id = $2
                 RETURNING pouch_balance, bank_balance`,
                [ids.guildId, ids.userId, currencyAmount]
            );

            pouchBalance = Number(balanceUpdate.rows[0].pouch_balance);
        }

        const inventoryChanges = [
            ...extractLegacyInventoryChanges(
                proposal.metadata,
                currentInventory
            ),
            ...itemRewards.map((reward) => ({
                itemId: reward.itemId,
                quantityDelta: reward.quantity,
            })),
        ];

        if (inventoryChanges.length > 0) {
            await applyInventoryChangesInTransaction(
                dbClient,
                ids.guildId,
                ids.userId,
                inventoryChanges
            );
        }

        if (Array.isArray(proposal.inventoryStateChanges) && proposal.inventoryStateChanges.length > 0) {
            await applyInventoryStateChangesInTransaction(
                dbClient,
                ids.guildId,
                ids.userId,
                proposal.inventoryStateChanges
            );
        }

        const receipts = receiptMap(currentMetadata);
        receipts[idempotencyKey] = proposal.result ?? {};

        const receiptEntries = Object.entries(receipts).slice(-50);

        const nextMetadata = {
            ...proposal.metadata,
            eventReceipts: Object.fromEntries(receiptEntries),
        };

        await saveEconomyMetadataInTransaction(
            dbClient,
            ids.guildId,
            ids.userId,
            nextMetadata
        );

        await dbClient.query('COMMIT');

        return {
            duplicate: false,
            transactionId: ledgerResult.rows[0].id,
            result: proposal.result ?? null,
            balances: {
                pouchBalance,
                bankBalance,
            },
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export async function getMemberInventory(client, guildId, userId) {
    const [metadata, inventory] = await Promise.all([
        getEconomyMetadata(client, guildId, userId),
        getInventory(client, guildId, userId),
    ]);

    return {
        inventory,
        upgrades:
            metadata.upgrades && typeof metadata.upgrades === 'object'
                ? metadata.upgrades
                : {},
    };
}

export default {
    applyEconomyOutcome,
    getMemberInventory,
};
