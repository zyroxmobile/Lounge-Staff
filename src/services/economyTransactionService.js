import { randomUUID } from 'node:crypto';
import { pgConfig } from '../config/database/postgres.js';
import { validateDiscordId } from '../utils/validation.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import { ensureEconomyAccount } from './economyAccountService.js';
import {
    ensureEconomyMetadataRow,
    readEconomyMetadataForUpdate,
    saveEconomyMetadataInTransaction,
} from './economyMetadataService.js';
import {
    getInventory,
    getInventoryForUpdate,
    getInventoryDetailsForUpdate,
    applyInventoryChangesInTransaction,
    applyInventoryStateChangesInTransaction,
} from './economyInventoryService.js';

const ACCOUNT_TABLE = pgConfig.tables.economy_accounts;
const TRANSACTION_TABLE = pgConfig.tables.economy_transactions;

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

function validateIds(guildId, userId) {
    const validGuildId = validateDiscordId(guildId, 'guildId');
    const validUserId = validateDiscordId(userId, 'userId');
    if (!validGuildId || !validUserId) {
        throw createError(
            'Invalid economy transaction identifiers',
            ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.'
        );
    }
    return { guildId: validGuildId, userId: validUserId };
}

function validateAmount(amount) {
    if (!Number.isSafeInteger(amount) || amount <= 0) {
        throw createError(
            'Invalid economy transaction amount',
            ErrorTypes.VALIDATION,
            'The amount must be a positive whole number.'
        );
    }
    return amount;
}

function validateBalanceType(balanceType) {
    if (!['pouch', 'bank'].includes(balanceType)) {
        throw createError(
            'Invalid economy balance type',
            ErrorTypes.VALIDATION,
            'Choose either pouch or bank.'
        );
    }
    return balanceType;
}

function validateIdempotencyKey(key) {
    if (key === undefined || key === null) return randomUUID();
    if (typeof key !== 'string' || key.length < 1 || key.length > 128) {
        throw createError(
            'Invalid idempotency key',
            ErrorTypes.VALIDATION,
            'The transaction request could not be validated.'
        );
    }
    return key;
}

function balanceColumn(balanceType) {
    return balanceType === 'pouch' ? 'pouch_balance' : 'bank_balance';
}

function normalizeBalance(row) {
    const pouchBalance = Number(row.pouch_balance);
    const bankBalance = Number(row.bank_balance);
    if (
        !Number.isSafeInteger(pouchBalance) ||
        !Number.isSafeInteger(bankBalance) ||
        pouchBalance < 0 ||
        bankBalance < 0
    ) {
        throw createError(
            'Invalid economy balance',
            ErrorTypes.DATABASE,
            'An account balance is invalid and requires investigation.'
        );
    }
    return { pouchBalance, bankBalance };
}

/**
 * Backward-compatible adapter for older callers that still return
 * metadata.inventory. The inventory JSON is converted into normalized
 * quantity deltas and removed before metadata is saved.
 */
function extractInventoryChanges(metadata, currentInventory, explicitChanges = []) {
    const changes = Array.isArray(explicitChanges) ? [...explicitChanges] : [];

    if (!metadata || !Object.prototype.hasOwnProperty.call(metadata, 'inventory')) {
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
        const desiredRaw = desiredInventory[itemId] ?? 0;
        const desired = Number(desiredRaw);

        if (!Number.isSafeInteger(desired) || desired < 0) {
            throw createError(
                'Invalid inventory quantity',
                ErrorTypes.VALIDATION,
                'Inventory quantities must be non-negative whole numbers.',
                { itemId, desired: desiredRaw }
            );
        }

        const delta = desired - current;
        if (delta !== 0) {
            changes.push({ itemId, quantityDelta: delta });
        }
    }

    delete metadata.inventory;
    return changes;
}

function getDuplicateMetadataReceipt(metadata, transaction) {
    if (!metadata || !transaction) return null;
    const receiptKeyByType = {
        daily_reward: 'lastDailyReceipt',
        work_reward: 'lastWorkReceipt',
        mine_reward: 'lastMineReceipt',
        scavenge_reward: 'lastScavengeReceipt',
        shop_purchase: 'lastPurchaseReceipt',
        beg_reward: 'lastBegReceipt',
    };
    const key = receiptKeyByType[transaction.transaction_type];
    return key && metadata[key] && typeof metadata[key] === 'object'
        ? metadata[key]
        : null;
}

async function getExistingTransaction(dbClient, guildId, idempotencyKey) {
    const result = await dbClient.query(
        `SELECT id, guild_id, user_id, transaction_type,
                amount, balance_type, related_user_id,
                description, idempotency_key, created_at
         FROM ${TRANSACTION_TABLE}
         WHERE guild_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [guildId, idempotencyKey]
    );
    return result.rows[0] || null;
}

async function insertLedgerEntry(dbClient, entry) {
    const result = await dbClient.query(
        `INSERT INTO ${TRANSACTION_TABLE}
            (guild_id, user_id, transaction_type, amount, balance_type,
             related_user_id, description, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (guild_id, idempotency_key)
         WHERE idempotency_key IS NOT NULL
         DO NOTHING
         RETURNING id, created_at`,
        [
            entry.guildId,
            entry.userId,
            entry.transactionType,
            entry.amount,
            entry.balanceType,
            entry.relatedUserId ?? null,
            entry.description ?? null,
            entry.idempotencyKey,
        ]
    );
    return result.rows[0] || null;
}

async function lockAccount(dbClient, guildId, userId) {
    const result = await dbClient.query(
        `SELECT guild_id, user_id, pouch_balance, bank_balance
         FROM ${ACCOUNT_TABLE}
         WHERE guild_id = $1 AND user_id = $2
         FOR UPDATE`,
        [guildId, userId]
    );
    if (!result.rows.length) {
        throw createError(
            'Economy account not found',
            ErrorTypes.DATABASE,
            'The economy account could not be found.'
        );
    }
    return result.rows[0];
}

async function updateBalance(dbClient, guildId, userId, balanceType, amount, operation) {
    const column = balanceColumn(balanceType);
    const operator = operation === 'add' ? '+' : '-';
    const result = await dbClient.query(
        `UPDATE ${ACCOUNT_TABLE}
         SET ${column} = ${column} ${operator} $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE guild_id = $1 AND user_id = $2
           AND ($4 = 'add' OR ${column} >= $3)
         RETURNING pouch_balance, bank_balance`,
        [guildId, userId, amount, operation]
    );
    if (!result.rows.length) {
        throw createError(
            'Insufficient economy funds',
            ErrorTypes.USER_INPUT,
            'You do not have enough funds for this transaction.'
        );
    }
    return normalizeBalance(result.rows[0]);
}

/**
 * Atomic balance + optional metadata transaction.
 * metadataUpdater runs while the account and metadata rows are locked and may
 * return { metadata, amount, direction, balanceType, result }. This is used by
 * daily/work/activity/purchase commands so reward, cooldown and inventory state
 * commit or roll back together.
 *
 * Set amount: 0 with a metadataUpdater for a metadata-only operation (for
 * example, a failed scavenge attempt that still consumes its cooldown). Such
 * operations do not create a currency ledger entry because no currency moved.
 */
export async function changeBalanceWithMetadata(
    client,
    {
        guildId,
        userId,
        amount = null,
        balanceType = 'pouch',
        direction = 'add',
        transactionType,
        description = null,
        idempotencyKey = null,
        metadataUpdater = null,
        maxBalance = null,
    }
) {
    const ids = validateIds(guildId, userId);
    validateBalanceType(balanceType);
    if (amount !== null && amount !== 0) validateAmount(amount);
    if (!['add', 'remove', 'none'].includes(direction)) {
        throw createError(
            'Invalid balance operation',
            ErrorTypes.VALIDATION,
            'The balance operation is invalid.'
        );
    }
    if (typeof transactionType !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(transactionType)) {
        throw createError(
            'Invalid transaction type',
            ErrorTypes.VALIDATION,
            'The transaction type is invalid.'
        );
    }
    if (metadataUpdater !== null && typeof metadataUpdater !== 'function') {
        throw new TypeError('metadataUpdater must be a function when supplied.');
    }
    if (maxBalance !== null && (!Number.isSafeInteger(maxBalance) || maxBalance < 0)) {
        throw createError(
            'Invalid maximum balance',
            ErrorTypes.VALIDATION,
            'The account limit is invalid.'
        );
    }

    const key = validateIdempotencyKey(idempotencyKey);
    const pool = getPool(client);
    await ensureEconomyAccount(client, ids.guildId, ids.userId);
    if (metadataUpdater) {
        await getInventory(client, ids.guildId, ids.userId);
    }
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');
        const lockedRow = await lockAccount(dbClient, ids.guildId, ids.userId);
        const balancesBefore = normalizeBalance(lockedRow);
        let metadata = null;
        let currentInventory = {};
        let currentInventoryDetails = {};

        if (metadataUpdater) {
            await ensureEconomyMetadataRow(dbClient, ids.guildId, ids.userId);
            metadata = await readEconomyMetadataForUpdate(dbClient, ids.guildId, ids.userId);
            currentInventoryDetails = await getInventoryDetailsForUpdate(
                dbClient, ids.guildId, ids.userId
            );
            currentInventory = Object.fromEntries(
                Object.entries(currentInventoryDetails).map(([itemId, record]) => [
                    itemId, record.quantity
                ])
            );
        }

        const existing = await getExistingTransaction(dbClient, ids.guildId, key);
        if (existing) {
            await dbClient.query('COMMIT');
            return {
                duplicate: true,
                transaction: existing,
                balances: balancesBefore,
                metadata,
                result: getDuplicateMetadataReceipt(metadata, existing),
            };
        }

        let proposal = {
            amount,
            direction,
            balanceType,
            metadata,
            result: null,
        };

        if (metadataUpdater) {
            const metadataForUpdater = {
                ...(metadata ? { ...metadata } : {}),
                inventory: { ...currentInventory },
            };
            const updatedProposal = await metadataUpdater(
                metadataForUpdater,
                balancesBefore,
                currentInventory,
                currentInventoryDetails
            );
            if (!updatedProposal || typeof updatedProposal !== 'object') {
                throw new TypeError('metadataUpdater must return a transaction proposal.');
            }
            proposal = { ...proposal, ...updatedProposal };
            if (proposal.metadata && typeof proposal.metadata === 'object') {
                proposal.inventoryChanges = extractInventoryChanges(
                    proposal.metadata,
                    currentInventory,
                    proposal.inventoryChanges
                );
            }
        }

        const finalAmount = proposal.amount ?? 0;
        const finalDirection = proposal.direction ?? 'none';
        const finalBalanceType = proposal.balanceType ?? balanceType;
        validateBalanceType(finalBalanceType);

        if (finalAmount !== 0) validateAmount(finalAmount);
        if (finalAmount === 0 && !metadataUpdater) {
            throw createError(
                'Empty economy transaction',
                ErrorTypes.VALIDATION,
                'The economy transaction contains no balance or metadata change.'
            );
        }
        if (finalAmount > 0 && !['add', 'remove'].includes(finalDirection)) {
            throw createError(
                'Invalid balance operation',
                ErrorTypes.VALIDATION,
                'The balance operation is invalid.'
            );
        }

        let balances = balancesBefore;
        let transactionId = null;
        const inventoryChanges = Array.isArray(proposal.inventoryChanges)
            ? proposal.inventoryChanges
            : [];

        if (finalAmount > 0) {
            if (maxBalance !== null && finalDirection === 'add') {
                const current = finalBalanceType === 'pouch'
                    ? balancesBefore.pouchBalance
                    : balancesBefore.bankBalance;
                if (current + finalAmount > maxBalance) {
                    throw createError(
                        'Balance capacity exceeded',
                        ErrorTypes.USER_INPUT,
                        'This transaction would exceed the account capacity.'
                    );
                }
            }

            const ledgerEntry = await insertLedgerEntry(dbClient, {
                guildId: ids.guildId,
                userId: ids.userId,
                transactionType,
                amount: finalAmount,
                balanceType: finalBalanceType,
                description,
                idempotencyKey: key,
            });

            if (!ledgerEntry) {
                const duplicate = await getExistingTransaction(dbClient, ids.guildId, key);
                await dbClient.query('COMMIT');
                return {
                    duplicate: true,
                    transaction: duplicate,
                    balances: balancesBefore,
                    metadata,
                    result: getDuplicateMetadataReceipt(metadata, duplicate),
                };
            }

            transactionId = ledgerEntry.id;
            balances = await updateBalance(
                dbClient,
                ids.guildId,
                ids.userId,
                finalBalanceType,
                finalAmount,
                finalDirection
            );
        } else if (inventoryChanges.length > 0) {
            const itemMovementAmount = inventoryChanges.reduce(
                (sum, change) => sum + Math.abs(Number(change.quantityDelta) || 0),
                0
            );

            if (!Number.isSafeInteger(itemMovementAmount) || itemMovementAmount <= 0) {
                throw createError(
                    'Invalid inventory movement',
                    ErrorTypes.VALIDATION,
                    'The inventory movement could not be recorded.'
                );
            }

            const ledgerEntry = await insertLedgerEntry(dbClient, {
                guildId: ids.guildId,
                userId: ids.userId,
                transactionType,
                amount: itemMovementAmount,
                balanceType: 'item',
                description,
                idempotencyKey: key,
            });

            if (!ledgerEntry) {
                const duplicate = await getExistingTransaction(dbClient, ids.guildId, key);
                await dbClient.query('COMMIT');
                return {
                    duplicate: true,
                    transaction: duplicate,
                    balances: balancesBefore,
                    metadata,
                    result: getDuplicateMetadataReceipt(metadata, duplicate),
                };
            }

            transactionId = ledgerEntry.id;
        }

        if (inventoryChanges.length > 0) {
            currentInventory = await applyInventoryChangesInTransaction(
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

        if (proposal.metadata && metadataUpdater) {
            metadata = await saveEconomyMetadataInTransaction(
                dbClient,
                ids.guildId,
                ids.userId,
                proposal.metadata
            );
        }

        await dbClient.query('COMMIT');
        return {
            duplicate: false,
            transactionId,
            balances,
            metadata,
            result: proposal.result ?? null,
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

/** Adds or removes funds from one authoritative account balance. */
export async function changeBalance(client, options) {
    return changeBalanceWithMetadata(client, options);
}

/** Transfers pouch funds between two members atomically. */
export async function transferPouch(
    client,
    {
        guildId,
        fromUserId,
        toUserId,
        amount,
        description = null,
        idempotencyKey = null,
    }
) {
    const sender = validateIds(guildId, fromUserId);
    const receiver = validateIds(guildId, toUserId);
    validateAmount(amount);
    if (sender.userId === receiver.userId) {
        throw createError(
            'Self-transfer rejected',
            ErrorTypes.VALIDATION,
            'You cannot transfer funds to yourself.'
        );
    }

    const key = validateIdempotencyKey(idempotencyKey);
    const pool = getPool(client);
    await ensureEconomyAccount(client, sender.guildId, sender.userId);
    await ensureEconomyAccount(client, receiver.guildId, receiver.userId);
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');
        const orderedIds = [sender.userId, receiver.userId].sort();
        const lockedAccounts = new Map();
        for (const userId of orderedIds) {
            lockedAccounts.set(
                userId,
                await lockAccount(dbClient, sender.guildId, userId)
            );
        }

        const existing = await getExistingTransaction(dbClient, sender.guildId, key);
        if (existing) {
            await dbClient.query('COMMIT');
            return {
                duplicate: true,
                transaction: existing,
                senderBalances: normalizeBalance(lockedAccounts.get(sender.userId)),
                receiverBalances: normalizeBalance(lockedAccounts.get(receiver.userId)),
            };
        }

        const ledgerEntry = await insertLedgerEntry(dbClient, {
            guildId: sender.guildId,
            userId: sender.userId,
            transactionType: 'transfer',
            amount,
            balanceType: 'pouch',
            relatedUserId: receiver.userId,
            description,
            idempotencyKey: key,
        });

        if (!ledgerEntry) {
            const duplicate = await getExistingTransaction(dbClient, sender.guildId, key);
            await dbClient.query('COMMIT');
            return {
                duplicate: true,
                transaction: duplicate,
                senderBalances: normalizeBalance(lockedAccounts.get(sender.userId)),
                receiverBalances: normalizeBalance(lockedAccounts.get(receiver.userId)),
            };
        }

        const senderBalances = await updateBalance(
            dbClient, sender.guildId, sender.userId, 'pouch', amount, 'remove'
        );
        const receiverBalances = await updateBalance(
            dbClient, sender.guildId, receiver.userId, 'pouch', amount, 'add'
        );
        await dbClient.query('COMMIT');
        return { duplicate: false, transactionId: ledgerEntry.id, senderBalances, receiverBalances };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

async function moveFunds(
    client,
    {
        guildId,
        userId,
        amount,
        fromBalance,
        toBalance,
        transactionType,
        idempotencyKey = null,
        maxToBalance = null,
    }
) {
    const ids = validateIds(guildId, userId);
    validateAmount(amount);
    validateBalanceType(fromBalance);
    validateBalanceType(toBalance);
    const key = validateIdempotencyKey(idempotencyKey);
    const pool = getPool(client);
    await ensureEconomyAccount(client, ids.guildId, ids.userId);
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');
        const lockedRow = await lockAccount(dbClient, ids.guildId, ids.userId);
        const balancesBefore = normalizeBalance(lockedRow);
        const existing = await getExistingTransaction(dbClient, ids.guildId, key);
        if (existing) {
            await dbClient.query('COMMIT');
            return { duplicate: true, transaction: existing, balances: balancesBefore };
        }

        if (maxToBalance !== null) {
            if (!Number.isSafeInteger(maxToBalance) || maxToBalance < 0) {
                throw createError(
                    'Invalid bank capacity',
                    ErrorTypes.VALIDATION,
                    'The bank capacity setting is invalid.'
                );
            }
            const currentToBalance = toBalance === 'pouch'
                ? balancesBefore.pouchBalance
                : balancesBefore.bankBalance;
            if (currentToBalance + amount > maxToBalance) {
                throw createError(
                    'Bank capacity exceeded',
                    ErrorTypes.USER_INPUT,
                    'This deposit would exceed your bank capacity.'
                );
            }
        }

        const ledgerEntry = await insertLedgerEntry(dbClient, {
            guildId: ids.guildId,
            userId: ids.userId,
            transactionType,
            amount,
            balanceType: `${fromBalance}_to_${toBalance}`,
            description: `${fromBalance} to ${toBalance}`,
            idempotencyKey: key,
        });
        if (!ledgerEntry) {
            const duplicate = await getExistingTransaction(dbClient, ids.guildId, key);
            await dbClient.query('COMMIT');
            return { duplicate: true, transaction: duplicate, balances: balancesBefore };
        }

        await updateBalance(dbClient, ids.guildId, ids.userId, fromBalance, amount, 'remove');
        const balances = await updateBalance(
            dbClient, ids.guildId, ids.userId, toBalance, amount, 'add'
        );
        await dbClient.query('COMMIT');
        return { duplicate: false, transactionId: ledgerEntry.id, balances };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export async function depositFunds(
    client,
    guildId,
    userId,
    amount,
    idempotencyKey = null,
    maxBankBalance = null
) {
    return moveFunds(client, {
        guildId,
        userId,
        amount,
        fromBalance: 'pouch',
        toBalance: 'bank',
        transactionType: 'deposit',
        idempotencyKey,
        maxToBalance: maxBankBalance,
    });
}

export async function withdrawFunds(client, guildId, userId, amount, idempotencyKey = null) {
    return moveFunds(client, {
        guildId,
        userId,
        amount,
        fromBalance: 'bank',
        toBalance: 'pouch',
        transactionType: 'withdraw',
        idempotencyKey,
    });
}

export default {
    changeBalance,
    changeBalanceWithMetadata,
    transferPouch,
    depositFunds,
    withdrawFunds,
};
