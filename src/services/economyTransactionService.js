import { randomUUID } from 'node:crypto';

import { pgConfig } from '../config/database/postgres.js';
import { validateDiscordId } from '../utils/validation.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import { ensureEconomyAccount } from './economyAccountService.js';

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

    return {
        guildId: validGuildId,
        userId: validUserId,
    };
}

function validateAmount(amount) {
    if (
        !Number.isSafeInteger(amount) ||
        amount <= 0
    ) {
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
    if (key === undefined || key === null) {
        return randomUUID();
    }

    if (
        typeof key !== 'string' ||
        key.length < 1 ||
        key.length > 128
    ) {
        throw createError(
            'Invalid idempotency key',
            ErrorTypes.VALIDATION,
            'The transaction request could not be validated.'
        );
    }

    return key;
}

function balanceColumn(balanceType) {
    return balanceType === 'pouch'
        ? 'pouch_balance'
        : 'bank_balance';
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

    return {
        pouchBalance,
        bankBalance,
    };
}

async function getExistingTransaction(
    dbClient,
    guildId,
    idempotencyKey
) {
    const result = await dbClient.query(
        `SELECT id, guild_id, user_id, transaction_type,
                amount, balance_type, related_user_id,
                description, idempotency_key, created_at
         FROM ${TRANSACTION_TABLE}
         WHERE guild_id = $1
           AND idempotency_key = $2
         LIMIT 1`,
        [guildId, idempotencyKey]
    );

    return result.rows[0] || null;
}

async function insertLedgerEntry(dbClient, entry) {
    const result = await dbClient.query(
        `INSERT INTO ${TRANSACTION_TABLE}
            (
                guild_id,
                user_id,
                transaction_type,
                amount,
                balance_type,
                related_user_id,
                description,
                idempotency_key
            )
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

async function lockAccount(
    dbClient,
    guildId,
    userId
) {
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

async function updateBalance(
    dbClient,
    guildId,
    userId,
    balanceType,
    amount,
    operation
) {
    const column = balanceColumn(balanceType);
    const operator = operation === 'add' ? '+' : '-';

    const result = await dbClient.query(
        `UPDATE ${ACCOUNT_TABLE}
         SET ${column} = ${column} ${operator} $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE guild_id = $1
           AND user_id = $2
           AND (
                $4 = 'add'
                OR ${column} >= $3
           )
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
 * Adds or removes funds from one account balance.
 *
 * direction: "add" or "remove"
 * balanceType: "pouch" or "bank"
 */
export async function changeBalance(
    client,
    {
        guildId,
        userId,
        amount,
        balanceType = 'pouch',
        direction,
        transactionType,
        description = null,
        idempotencyKey = null,
    }
) {
    const ids = validateIds(guildId, userId);
    validateAmount(amount);
    validateBalanceType(balanceType);

    if (!['add', 'remove'].includes(direction)) {
        throw createError(
            'Invalid balance operation',
            ErrorTypes.VALIDATION,
            'The balance operation is invalid.'
        );
    }

    if (
        typeof transactionType !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(transactionType)
    ) {
        throw createError(
            'Invalid transaction type',
            ErrorTypes.VALIDATION,
            'The transaction type is invalid.'
        );
    }

    const key = validateIdempotencyKey(idempotencyKey);
    const pool = getPool(client);

    await ensureEconomyAccount(
        client,
        ids.guildId,
        ids.userId
    );

    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        await lockAccount(
            dbClient,
            ids.guildId,
            ids.userId
        );

        const existing = await getExistingTransaction(
            dbClient,
            ids.guildId,
            key
        );

        if (existing) {
            await dbClient.query('COMMIT');

            return {
                duplicate: true,
                transaction: existing,
            };
        }

        const ledgerEntry = await insertLedgerEntry(
            dbClient,
            {
                guildId: ids.guildId,
                userId: ids.userId,
                transactionType,
                amount,
                balanceType,
                description,
                idempotencyKey: key,
            }
        );

        if (!ledgerEntry) {
            const duplicate = await getExistingTransaction(
                dbClient,
                ids.guildId,
                key
            );

            await dbClient.query('COMMIT');

            return {
                duplicate: true,
                transaction: duplicate,
            };
        }

        const balances = await updateBalance(
            dbClient,
            ids.guildId,
            ids.userId,
            balanceType,
            amount,
            direction
        );

        await dbClient.query('COMMIT');

        return {
            duplicate: false,
            transactionId: ledgerEntry.id,
            balances,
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
 * Both accounts and the ledger entry are changed atomically.
 */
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

    await ensureEconomyAccount(
        client,
        sender.guildId,
        sender.userId
    );

    await ensureEconomyAccount(
        client,
        receiver.guildId,
        receiver.userId
    );

    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        const orderedIds = [
            sender.userId,
            receiver.userId,
        ].sort();

        const lockedAccounts = new Map();

        for (const userId of orderedIds) {
            const account = await lockAccount(
                dbClient,
                sender.guildId,
                userId
            );

            lockedAccounts.set(userId, account);
        }

        const existing = await getExistingTransaction(
            dbClient,
            sender.guildId,
            key
        );

        if (existing) {
            await dbClient.query('COMMIT');

            return {
                duplicate: true,
                transaction: existing,
            };
        }

        const ledgerEntry = await insertLedgerEntry(
            dbClient,
            {
                guildId: sender.guildId,
                userId: sender.userId,
                transactionType: 'transfer',
                amount,
                balanceType: 'pouch',
                relatedUserId: receiver.userId,
                description,
                idempotencyKey: key,
            }
        );

        if (!ledgerEntry) {
            const duplicate = await getExistingTransaction(
                dbClient,
                sender.guildId,
                key
            );

            await dbClient.query('COMMIT');

            return {
                duplicate: true,
                transaction: duplicate,
            };
        }

        const senderBalances = await updateBalance(
            dbClient,
            sender.guildId,
            sender.userId,
            'pouch',
            amount,
            'remove'
        );

        const receiverBalances = await updateBalance(
            dbClient,
            receiver.guildId,
            receiver.userId,
            'pouch',
            amount,
            'add'
        );

        await dbClient.query('COMMIT');

        return {
            duplicate: false,
            transactionId: ledgerEntry.id,
            senderBalances,
            receiverBalances,
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

/**
 * Moves funds between pouch and bank.
 * No fees or interest are applied.
 */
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
    }
) {
    const ids = validateIds(guildId, userId);
    validateAmount(amount);

    const key = validateIdempotencyKey(idempotencyKey);
    const pool = getPool(client);

    await ensureEconomyAccount(
        client,
        ids.guildId,
        ids.userId
    );

    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        await lockAccount(
            dbClient,
            ids.guildId,
            ids.userId
        );

        const existing = await getExistingTransaction(
            dbClient,
            ids.guildId,
            key
        );

        if (existing) {
            await dbClient.query('COMMIT');

            return {
                duplicate: true,
                transaction: existing,
            };
        }

        const ledgerEntry = await insertLedgerEntry(
            dbClient,
            {
                guildId: ids.guildId,
                userId: ids.userId,
                transactionType,
                amount,
                balanceType: `${fromBalance}_to_${toBalance}`,
                description: `${fromBalance} to ${toBalance}`,
                idempotencyKey: key,
            }
        );

        if (!ledgerEntry) {
            const duplicate = await getExistingTransaction(
                dbClient,
                ids.guildId,
                key
            );

            await dbClient.query('COMMIT');

            return {
                duplicate: true,
                transaction: duplicate,
            };
        }

        await updateBalance(
            dbClient,
            ids.guildId,
            ids.userId,
            fromBalance,
            amount,
            'remove'
        );

        const balances = await updateBalance(
            dbClient,
            ids.guildId,
            ids.userId,
            toBalance,
            amount,
            'add'
        );

        await dbClient.query('COMMIT');

        return {
            duplicate: false,
            transactionId: ledgerEntry.id,
            balances,
        };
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
    idempotencyKey = null
) {
    return moveFunds(client, {
        guildId,
        userId,
        amount,
        fromBalance: 'pouch',
        toBalance: 'bank',
        transactionType: 'deposit',
        idempotencyKey,
    });
}

export async function withdrawFunds(
    client,
    guildId,
    userId,
    amount,
    idempotencyKey = null
) {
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
    transferPouch,
    depositFunds,
    withdrawFunds,
};
