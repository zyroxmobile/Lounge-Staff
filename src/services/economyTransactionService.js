import { pgConfig } from '../config/database/postgres.js';
import { validateDiscordId } from '../utils/validation.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import { ensureEconomyAccount } from './economyAccountService.js';

const ACCOUNT_TABLE = pgConfig.tables.economy_accounts;

// This table must be created by the accompanying schema update before deployment.
const TRANSACTION_TABLE = 'economy_transactions';

const BALANCE_COLUMNS = Object.freeze({
    pouch: 'pouch_balance',
    bank: 'bank_balance',
});

function getPool(client) {
    const pool = client?.db?.pool;

    if (!pool || typeof pool.connect !== 'function') {
        throw createError(
            'PostgreSQL pool is unavailable',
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
            'Invalid economy account identifiers',
            ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.'
        );
    }

    return {
        guildId: validGuildId,
        userId: validUserId,
    };
}

function validateAmount(amount) {
    if (!Number.isSafeInteger(amount) || amount <= 0) {
        throw createError(
            'Invalid transaction amount',
            ErrorTypes.VALIDATION,
            'Enter a positive whole-number amount.'
        );
    }

    return amount;
}

function validateBalanceType(balanceType) {
    if (!Object.hasOwn(BALANCE_COLUMNS, balanceType)) {
        throw createError(
            'Invalid balance type',
            ErrorTypes.VALIDATION,
            'The requested account balance type is invalid.'
        );
    }

    return BALANCE_COLUMNS[balanceType];
}

function validateDescription(description) {
    if (description === undefined || description === null) {
        return null;
    }

    if (typeof description !== 'string') {
        throw createError(
            'Invalid transaction description',
            ErrorTypes.VALIDATION,
            'The transaction description is invalid.'
        );
    }

    return description.trim().slice(0, 500) || null;
}

function validateIdempotencyKey(key) {
    if (key === undefined || key === null) {
        return null;
    }

    if (
        typeof key !== 'string' ||
        key.trim().length === 0 ||
        key.length > 150
    ) {
        throw createError(
            'Invalid idempotency key',
            ErrorTypes.VALIDATION,
            'The transaction request could not be validated.'
        );
    }

    return key.trim();
}

function normalizeBalance(row, balanceType) {
    if (!row) {
        throw createError(
            'Economy account was not found',
            ErrorTypes.DATABASE,
            'The account could not be retrieved.'
        );
    }

    const column = BALANCE_COLUMNS[balanceType];
    const balance = Number(row[column]);

    if (!Number.isSafeInteger(balance) || balance < 0) {
        throw createError(
            'Invalid stored economy balance',
            ErrorTypes.DATABASE,
            'The account contains an invalid balance.'
        );
    }

    return balance;
}

async function lockAccount(dbClient, guildId, userId) {
    const result = await dbClient.query(
        `SELECT guild_id, user_id, pouch_balance, bank_balance
         FROM ${ACCOUNT_TABLE}
         WHERE guild_id = $1 AND user_id = $2
         FOR UPDATE`,
        [guildId, userId]
    );

    return result.rows[0] || null;
}

async function insertLedgerEntry(dbClient, {
    guildId,
    userId,
    transactionType,
    amount,
    balanceType,
    relatedUserId = null,
    description = null,
    idempotencyKey = null,
}) {
    await dbClient.query(
        `INSERT INTO ${TRANSACTION_TABLE} (
            guild_id,
            user_id,
            transaction_type,
            amount,
            balance_type,
            related_user_id,
            description,
            idempotency_key
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
            guildId,
            userId,
            transactionType,
            amount,
            balanceType,
            relatedUserId,
            description,
            idempotencyKey,
        ]
    );
}

async function findExistingTransaction(dbClient, guildId, idempotencyKey) {
    if (!idempotencyKey) {
        return null;
    }

    const result = await dbClient.query(
        `SELECT id, guild_id, user_id, transaction_type, amount,
                balance_type, related_user_id, description, created_at
         FROM ${TRANSACTION_TABLE}
         WHERE guild_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [guildId, idempotencyKey]
    );

    return result.rows[0] || null;
}

function normalizeTransaction(row) {
    return {
        id: row.id,
        guildId: row.guild_id,
        userId: row.user_id,
        type: row.transaction_type,
        amount: Number(row.amount),
        balanceType: row.balance_type,
        relatedUserId: row.related_user_id,
        description: row.description,
        createdAt: row.created_at,
    };
}

/**
 * Changes one member's pouch or bank balance.
 *
 * direction:
 * - credit: add funds
 * - debit: remove funds
 */
export async function changeBalance(client, {
    guildId,
    userId,
    amount,
    balanceType = 'pouch',
    direction,
    transactionType,
    description = null,
    idempotencyKey = null,
}) {
    const ids = validateIds(guildId, userId);
    const validAmount = validateAmount(amount);
    const column = validateBalanceType(balanceType);
    const validDescription = validateDescription(description);
    const validIdempotencyKey = validateIdempotencyKey(idempotencyKey);

    if (!['credit', 'debit'].includes(direction)) {
        throw createError(
            'Invalid balance operation',
            ErrorTypes.VALIDATION,
            'The requested balance operation is invalid.'
        );
    }

    if (
        typeof transactionType !== 'string' ||
        transactionType.trim().length === 0 ||
        transactionType.length > 80
    ) {
        throw createError(
            'Invalid transaction type',
            ErrorTypes.VALIDATION,
            'The transaction type is invalid.'
        );
    }

    await ensureEconomyAccount(client, ids.guildId, ids.userId);

    const pool = getPool(client);
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        if (validIdempotencyKey) {
            const existing = await findExistingTransaction(
                dbClient,
                ids.guildId,
                validIdempotencyKey
            );

            if (existing) {
                await dbClient.query('COMMIT');

                return {
                    duplicate: true,
                    transaction: normalizeTransaction(existing),
                };
            }
        }

        const account = await lockAccount(
            dbClient,
            ids.guildId,
            ids.userId
        );

        if (!account) {
            throw createError(
                'Economy account not found during balance operation',
                ErrorTypes.DATABASE,
                'The account could not be updated.'
            );
        }

        const currentBalance = normalizeBalance(account, balanceType);

        if (direction === 'debit' && currentBalance < validAmount) {
            throw createError(
                'Insufficient economy funds',
                ErrorTypes.VALIDATION,
                `You do not have enough ${balanceType} funds for this transaction.`,
                { expected: validAmount, available: currentBalance }
            );
        }

        const newBalance = direction === 'credit'
            ? currentBalance + validAmount
            : currentBalance - validAmount;

        if (!Number.isSafeInteger(newBalance) || newBalance < 0) {
            throw createError(
                'Economy balance would exceed supported limits',
                ErrorTypes.VALIDATION,
                'That transaction amount is too large.'
            );
        }

        await dbClient.query(
            `UPDATE ${ACCOUNT_TABLE}
             SET ${column} = $3,
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2`,
            [ids.guildId, ids.userId, newBalance]
        );

        await insertLedgerEntry(dbClient, {
            guildId: ids.guildId,
            userId: ids.userId,
            transactionType: transactionType.trim(),
            amount: validAmount,
            balanceType,
            description: validDescription,
            idempotencyKey: validIdempotencyKey,
        });

        await dbClient.query('COMMIT');

        return {
            duplicate: false,
            guildId: ids.guildId,
            userId: ids.userId,
            balanceType,
            previousBalance: currentBalance,
            newBalance,
            amount: validAmount,
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

/**
 * Transfers pouch funds between two members.
 */
export async function transferPouch(client, {
    guildId,
    fromUserId,
    toUserId,
    amount,
    description = null,
    idempotencyKey = null,
}) {
    const validGuildId = validateDiscordId(guildId, 'guildId');
    const sender = validateDiscordId(fromUserId, 'fromUserId');
    const recipient = validateDiscordId(toUserId, 'toUserId');
    const validAmount = validateAmount(amount);
    const validDescription = validateDescription(description);
    const validIdempotencyKey = validateIdempotencyKey(idempotencyKey);

    if (!validGuildId || !sender || !recipient) {
        throw createError(
            'Invalid transfer identifiers',
            ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.'
        );
    }

    if (sender === recipient) {
        throw createError(
            'Self-transfer rejected',
            ErrorTypes.VALIDATION,
            'You cannot transfer funds to yourself.'
        );
    }

    await ensureEconomyAccount(client, validGuildId, sender);
    await ensureEconomyAccount(client, validGuildId, recipient);

    const pool = getPool(client);
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        if (validIdempotencyKey) {
            const existing = await findExistingTransaction(
                dbClient,
                validGuildId,
                validIdempotencyKey
            );

            if (existing) {
                await dbClient.query('COMMIT');

                return {
                    duplicate: true,
                    transaction: normalizeTransaction(existing),
                };
            }
        }

        // Consistent lock ordering reduces deadlock risk.
        const orderedIds = [sender, recipient].sort();

        const lockedAccounts = new Map();

        for (const userId of orderedIds) {
            const account = await lockAccount(
                dbClient,
                validGuildId,
                userId
            );

            if (!account) {
                throw createError(
                    'Transfer account not found',
                    ErrorTypes.DATABASE,
                    'One of the accounts could not be retrieved.'
                );
            }

            lockedAccounts.set(userId, account);
        }

        const senderAccount = lockedAccounts.get(sender);
        const recipientAccount = lockedAccounts.get(recipient);

        const senderBalance = normalizeBalance(senderAccount, 'pouch');
        const recipientBalance = normalizeBalance(recipientAccount, 'pouch');

        if (senderBalance < validAmount) {
            throw createError(
                'Insufficient transfer funds',
                ErrorTypes.VALIDATION,
                'You do not have enough pouch funds for this transfer.'
            );
        }

        const recipientNewBalance = recipientBalance + validAmount;

        if (!Number.isSafeInteger(recipientNewBalance)) {
            throw createError(
                'Recipient balance exceeds supported limits',
                ErrorTypes.VALIDATION,
                'The recipient cannot receive that amount.'
            );
        }

        await dbClient.query(
            `UPDATE ${ACCOUNT_TABLE}
             SET pouch_balance = $3,
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2`,
            [validGuildId, sender, senderBalance - validAmount]
        );

        await dbClient.query(
            `UPDATE ${ACCOUNT_TABLE}
             SET pouch_balance = $3,
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2`,
            [validGuildId, recipient, recipientNewBalance]
        );

        await insertLedgerEntry(dbClient, {
            guildId: validGuildId,
            userId: sender,
            transactionType: 'transfer_out',
            amount: validAmount,
            balanceType: 'pouch',
            relatedUserId: recipient,
            description: validDescription,
            idempotencyKey: validIdempotencyKey
                ? `${validIdempotencyKey}:out`
                : null,
        });

        await insertLedgerEntry(dbClient, {
            guildId: validGuildId,
            userId: recipient,
            transactionType: 'transfer_in',
            amount: validAmount,
            balanceType: 'pouch',
            relatedUserId: sender,
            description: validDescription,
            idempotencyKey: validIdempotencyKey
                ? `${validIdempotencyKey}:in`
                : null,
        });

        await dbClient.query('COMMIT');

        return {
            duplicate: false,
            guildId: validGuildId,
            fromUserId: sender,
            toUserId: recipient,
            amount: validAmount,
            senderBalance: senderBalance - validAmount,
            recipientBalance: recipientNewBalance,
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

/**
 * Moves funds from pouch to bank.
 */
export async function depositFunds(client, {
    guildId,
    userId,
    amount,
    description = 'Bank deposit',
    idempotencyKey = null,
}) {
    const validAmount = validateAmount(amount);

    await ensureEconomyAccount(client, guildId, userId);

    const pool = getPool(client);
    const ids = validateIds(guildId, userId);
    const validDescription = validateDescription(description);
    const validKey = validateIdempotencyKey(idempotencyKey);

    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        if (validKey) {
            const existing = await findExistingTransaction(
                dbClient,
                ids.guildId,
                validKey
            );

            if (existing) {
                await dbClient.query('COMMIT');
                return {
                    duplicate: true,
                    transaction: normalizeTransaction(existing),
                };
            }
        }

        const account = await lockAccount(
            dbClient,
            ids.guildId,
            ids.userId
        );

        if (!account) {
            throw createError(
                'Economy account not found',
                ErrorTypes.DATABASE,
                'Your account could not be retrieved.'
            );
        }

        const pouch = normalizeBalance(account, 'pouch');
        const bank = normalizeBalance(account, 'bank');

        if (pouch < validAmount) {
            throw createError(
                'Insufficient pouch funds',
                ErrorTypes.VALIDATION,
                'You do not have enough pouch funds to deposit that amount.'
            );
        }

        const newBank = bank + validAmount;

        if (!Number.isSafeInteger(newBank)) {
            throw createError(
                'Bank balance exceeds supported limits',
                ErrorTypes.VALIDATION,
                'That deposit amount is too large.'
            );
        }

        await dbClient.query(
            `UPDATE ${ACCOUNT_TABLE}
             SET pouch_balance = $3,
                 bank_balance = $4,
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2`,
            [ids.guildId, ids.userId, pouch - validAmount, newBank]
        );

        await insertLedgerEntry(dbClient, {
            guildId: ids.guildId,
            userId: ids.userId,
            transactionType: 'deposit',
            amount: validAmount,
            balanceType: 'bank',
            description: validDescription,
            idempotencyKey: validKey,
        });

        await dbClient.query('COMMIT');

        return {
            duplicate: false,
            amount: validAmount,
            pouchBalance: pouch - validAmount,
            bankBalance: newBank,
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

/**
 * Moves funds from bank to pouch.
 */
export async function withdrawFunds(client, {
    guildId,
    userId,
    amount,
    description = 'Bank withdrawal',
    idempotencyKey = null,
}) {
    const validAmount = validateAmount(amount);

    await ensureEconomyAccount(client, guildId, userId);

    const pool = getPool(client);
    const ids = validateIds(guildId, userId);
    const validDescription = validateDescription(description);
    const validKey = validateIdempotencyKey(idempotencyKey);

    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        if (validKey) {
            const existing = await findExistingTransaction(
                dbClient,
                ids.guildId,
                validKey
            );

            if (existing) {
                await dbClient.query('COMMIT');
                return {
                    duplicate: true,
                    transaction: normalizeTransaction(existing),
                };
            }
        }

        const account = await lockAccount(
            dbClient,
            ids.guildId,
            ids.userId
        );

        if (!account) {
            throw createError(
                'Economy account not found',
                ErrorTypes.DATABASE,
                'Your account could not be retrieved.'
            );
        }

        const pouch = normalizeBalance(account, 'pouch');
        const bank = normalizeBalance(account, 'bank');

        if (bank < validAmount) {
            throw createError(
                'Insufficient bank funds',
                ErrorTypes.VALIDATION,
                'You do not have enough bank funds to withdraw that amount.'
            );
        }

        const newPouch = pouch + validAmount;

        if (!Number.isSafeInteger(newPouch)) {
            throw createError(
                'Pouch balance exceeds supported limits',
                ErrorTypes.VALIDATION,
                'That withdrawal amount is too large.'
            );
        }

        await dbClient.query(
            `UPDATE ${ACCOUNT_TABLE}
             SET pouch_balance = $3,
                 bank_balance = $4,
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2`,
            [ids.guildId, ids.userId, newPouch, bank - validAmount]
        );

        await insertLedgerEntry(dbClient, {
            guildId: ids.guildId,
            userId: ids.userId,
            transactionType: 'withdraw',
            amount: validAmount,
            balanceType: 'pouch',
            description: validDescription,
            idempotencyKey: validKey,
        });

        await dbClient.query('COMMIT');

        return {
            duplicate: false,
            amount: validAmount,
            pouchBalance: newPouch,
            bankBalance: bank - validAmount,
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export default {
    changeBalance,
    transferPouch,
    depositFunds,
    withdrawFunds,
};
