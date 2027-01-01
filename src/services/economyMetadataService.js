import { pgConfig } from '../config/database/postgres.js';
import { ensureEconomyAccount } from './economyAccountService.js';
import { getInventory } from './economyInventoryService.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';

const ECONOMY_TABLE = pgConfig.tables.economy;

function getPool(client) {
    const pool = client?.db?.pool;
    if (!pool || typeof pool.connect !== 'function' || typeof pool.query !== 'function') {
        throw createError(
            'Economy database unavailable',
            ErrorTypes.DATABASE,
            'The economy database is currently unavailable.'
        );
    }
    return pool;
}

function toPlainObject(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) return { ...value };
    return {};
}

function stripBalanceFields(value) {
    const metadata = toPlainObject(value);
    // Balances belong exclusively to economy_accounts. Never write these fields
    // into the legacy JSON document or its legacy balance columns.
    delete metadata.wallet;
    delete metadata.bank;
    delete metadata.pouchBalance;
    delete metadata.bankBalance;
    // Item quantities now live in economy_inventory, not metadata JSONB.
    delete metadata.inventory;
    return metadata;
}

function normalizeMetadataRow(row) {
    if (!row) return {};
    const data = stripBalanceFields(row.data);
    return {
        ...data,
        jobTier: Number(data.jobTier ?? row.job_tier ?? 1),
        shiftsCompleted: Number(data.shiftsCompleted ?? row.shifts_completed ?? 0),
        shiftDays: Number(data.shiftDays ?? row.shift_days ?? 0),
        dailyStreak: Number(data.dailyStreak ?? row.daily_streak ?? 0),
        inventory: {},
        upgrades: toPlainObject(data.upgrades),
        cooldowns: toPlainObject(data.cooldowns),
    };
}

/** Must be called inside the caller's PostgreSQL transaction. */
export async function ensureEconomyMetadataRow(dbClient, guildId, userId) {
    await dbClient.query(
        `INSERT INTO ${ECONOMY_TABLE}
            (guild_id, user_id, balance, bank, job_tier, shifts_completed,
             shift_days, daily_streak, data, created_at, updated_at)
         VALUES ($1, $2, 0, 0, 1, 0, 0, 0, '{}'::jsonb,
                 CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT (guild_id, user_id) DO NOTHING`,
        [guildId, userId]
    );
}

/** Must be called inside a transaction after ensureEconomyMetadataRow. */
export async function readEconomyMetadataForUpdate(dbClient, guildId, userId) {
    const result = await dbClient.query(
        `SELECT data, job_tier, shifts_completed, shift_days, daily_streak
         FROM ${ECONOMY_TABLE}
         WHERE guild_id = $1 AND user_id = $2
         FOR UPDATE`,
        [guildId, userId]
    );

    if (!result.rows.length) {
        throw createError(
            'Economy metadata record missing',
            ErrorTypes.DATABASE,
            'Your economy data could not be loaded. Please try again.'
        );
    }

    return normalizeMetadataRow(result.rows[0]);
}

/** Must be called inside the caller's PostgreSQL transaction. */
export async function saveEconomyMetadataInTransaction(dbClient, guildId, userId, value) {
    const metadata = stripBalanceFields(value);
    const jobTier = Math.max(1, Math.floor(Number(metadata.jobTier) || 1));
    const shiftsCompleted = Math.max(0, Math.floor(Number(metadata.shiftsCompleted) || 0));
    const shiftDays = Math.max(0, Math.floor(Number(metadata.shiftDays) || 0));
    const dailyStreak = Math.max(0, Math.floor(Number(metadata.dailyStreak) || 0));

    await dbClient.query(
        `UPDATE ${ECONOMY_TABLE}
         SET job_tier = $3,
             shifts_completed = $4,
             shift_days = $5,
             daily_streak = $6,
             data = $7::jsonb,
             updated_at = CURRENT_TIMESTAMP
         WHERE guild_id = $1 AND user_id = $2`,
        [
            guildId,
            userId,
            jobTier,
            shiftsCompleted,
            shiftDays,
            dailyStreak,
            JSON.stringify(metadata),
        ]
    );

    return metadata;
}

export async function getEconomyMetadata(client, guildId, userId) {
    const pool = getPool(client);
    const result = await pool.query(
        `SELECT data, job_tier, shifts_completed, shift_days, daily_streak
         FROM ${ECONOMY_TABLE}
         WHERE guild_id = $1 AND user_id = $2
         LIMIT 1`,
        [String(guildId), String(userId)]
    );
    return result.rows.length ? normalizeMetadataRow(result.rows[0]) : {};
}

/**
 * Atomically merges metadata without accepting or persisting wallet/bank fields.
 * Object-valued inventory/upgrades/cooldowns are merged to avoid clobbering
 * unrelated keys when older callers submit a partial metadata object.
 */
export async function setEconomyMetadata(client, guildId, userId, value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw createError(
            'Invalid economy metadata',
            ErrorTypes.VALIDATION,
            'The economy update could not be validated.'
        );
    }

    await ensureEconomyAccount(client, guildId, userId);
    await getInventory(client, guildId, userId);
    const pool = getPool(client);
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');
        await ensureEconomyMetadataRow(dbClient, String(guildId), String(userId));
        const current = await readEconomyMetadataForUpdate(
            dbClient,
            String(guildId),
            String(userId)
        );
        const incoming = stripBalanceFields(value);
        const next = { ...current, ...incoming };

        for (const key of ['inventory', 'upgrades', 'cooldowns']) {
            if (incoming[key] && typeof incoming[key] === 'object' && !Array.isArray(incoming[key])) {
                next[key] = { ...(current[key] || {}), ...incoming[key] };
            }
        }

        await saveEconomyMetadataInTransaction(
            dbClient,
            String(guildId),
            String(userId),
            next
        );
        await dbClient.query('COMMIT');
        return true;
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

/**
 * Serializes a metadata-only update under a row lock. Use a balance transaction
 * instead when the same action also changes Crystals.
 */
export async function mutateEconomyMetadata(client, guildId, userId, updater) {
    if (typeof updater !== 'function') {
        throw new TypeError('Economy metadata updater must be a function.');
    }

    await ensureEconomyAccount(client, guildId, userId);
    await getInventory(client, guildId, userId);
    const pool = getPool(client);
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');
        await ensureEconomyMetadataRow(dbClient, String(guildId), String(userId));
        const current = await readEconomyMetadataForUpdate(
            dbClient,
            String(guildId),
            String(userId)
        );
        const updated = await updater({ ...current });
        if (!updated || typeof updated !== 'object' || Array.isArray(updated)) {
            throw new TypeError('Economy metadata updater must return an object.');
        }
        const saved = await saveEconomyMetadataInTransaction(
            dbClient,
            String(guildId),
            String(userId),
            updated
        );
        await dbClient.query('COMMIT');
        return saved;
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export default {
    getEconomyMetadata,
    setEconomyMetadata,
    mutateEconomyMetadata,
    ensureEconomyMetadataRow,
    readEconomyMetadataForUpdate,
    saveEconomyMetadataInTransaction,
};
