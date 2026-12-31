import { pgConfig } from '../config/database/postgres.js';
import { validateDiscordId } from '../utils/validation.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';

const ACCOUNT_TABLE = pgConfig.tables.economy_accounts;
const LEGACY_ECONOMY_TABLE = pgConfig.tables.economy;
const GUILD_TABLE = pgConfig.tables.guilds;
const USER_TABLE = pgConfig.tables.users;

function validateAccountIds(guildId, userId) {
    const validGuildId = validateDiscordId(guildId, 'guildId');
    const validUserId = validateDiscordId(userId, 'userId');
    if (!validGuildId || !validUserId) {
        throw createError(
            'Invalid economy account identifiers',
            ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.',
            { guildId, userId }
        );
    }
    return { guildId: validGuildId, userId: validUserId };
}

function getPool(client) {
    const pool = client?.db?.pool;
    if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') {
        throw createError(
            'Database unavailable',
            ErrorTypes.DATABASE,
            'The economy database is currently unavailable.'
        );
    }
    return pool;
}

function normalizeAccount(row) {
    if (!row) return null;
    const pouchBalance = Number(row.pouch_balance);
    const bankBalance = Number(row.bank_balance);
    if (
        !Number.isSafeInteger(pouchBalance) ||
        !Number.isSafeInteger(bankBalance) ||
        pouchBalance < 0 ||
        bankBalance < 0
    ) {
        throw createError(
            'Invalid economy account balance',
            ErrorTypes.DATABASE,
            'The account contains an invalid balance and requires investigation.'
        );
    }
    return {
        guildId: row.guild_id,
        userId: row.user_id,
        pouchBalance,
        bankBalance,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

/**
 * Seed a new account from the last known legacy balance without overwriting
 * any account that already has ledger activity. This is deliberately
 * non-destructive and safe to run repeatedly during the transition.
 */
async function seedFromLegacyBalance(dbClient, guildId, userId) {
    await dbClient.query(
        `INSERT INTO ${ACCOUNT_TABLE}
            (guild_id, user_id, pouch_balance, bank_balance)
         SELECT
            e.guild_id,
            e.user_id,
            GREATEST(
                CASE
                    WHEN COALESCE(e.data->>'wallet', '') ~ '^-?[0-9]+$'
                        THEN (e.data->>'wallet')::bigint
                    ELSE COALESCE(e.balance, 0)
                END,
                0
            ),
            GREATEST(
                CASE
                    WHEN COALESCE(e.data->>'bank', '') ~ '^-?[0-9]+$'
                        THEN (e.data->>'bank')::bigint
                    ELSE COALESCE(e.bank, 0)
                END,
                0
            )
         FROM ${LEGACY_ECONOMY_TABLE} e
         WHERE e.guild_id = $1 AND e.user_id = $2
         ON CONFLICT (guild_id, user_id) DO NOTHING`,
        [guildId, userId]
    );

    await dbClient.query(
        `INSERT INTO ${ACCOUNT_TABLE}
            (guild_id, user_id, pouch_balance, bank_balance)
         VALUES ($1, $2, 0, 0)
         ON CONFLICT (guild_id, user_id) DO NOTHING`,
        [guildId, userId]
    );
}

export async function ensureEconomyAccount(client, guildId, userId) {
    const ids = validateAccountIds(guildId, userId);
    const pool = getPool(client);
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');
        await dbClient.query(
            `INSERT INTO ${GUILD_TABLE} (id, created_at)
             VALUES ($1, CURRENT_TIMESTAMP)
             ON CONFLICT (id) DO NOTHING`,
            [ids.guildId]
        );
        await dbClient.query(
            `INSERT INTO ${USER_TABLE} (id, created_at)
             VALUES ($1, CURRENT_TIMESTAMP)
             ON CONFLICT (id) DO NOTHING`,
            [ids.userId]
        );

        await seedFromLegacyBalance(dbClient, ids.guildId, ids.userId);

        const selected = await dbClient.query(
            `SELECT guild_id, user_id, pouch_balance, bank_balance,
                    created_at, updated_at
             FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1 AND user_id = $2`,
            [ids.guildId, ids.userId]
        );
        if (!selected.rows.length) {
            throw new Error('Economy account could not be created or retrieved.');
        }

        await dbClient.query('COMMIT');
        return normalizeAccount(selected.rows[0]);
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export async function getEconomyAccount(client, guildId, userId) {
    const ids = validateAccountIds(guildId, userId);
    const pool = getPool(client);
    const result = await pool.query(
        `SELECT guild_id, user_id, pouch_balance, bank_balance,
                created_at, updated_at
         FROM ${ACCOUNT_TABLE}
         WHERE guild_id = $1 AND user_id = $2`,
        [ids.guildId, ids.userId]
    );
    return result.rows.length ? normalizeAccount(result.rows[0]) : null;
}

export async function getOrCreateEconomyAccount(client, guildId, userId) {
    return ensureEconomyAccount(client, guildId, userId);
}

export async function getPouchBalance(client, guildId, userId) {
    const account = await ensureEconomyAccount(client, guildId, userId);
    return account.pouchBalance;
}

export async function getBankBalance(client, guildId, userId) {
    const account = await ensureEconomyAccount(client, guildId, userId);
    return account.bankBalance;
}

export default {
    ensureEconomyAccount,
    getEconomyAccount,
    getOrCreateEconomyAccount,
    getPouchBalance,
    getBankBalance,
};
