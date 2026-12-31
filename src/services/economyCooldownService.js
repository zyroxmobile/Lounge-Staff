import { pgConfig } from '../config/database/postgres.js';
import { validateDiscordId } from '../utils/validation.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';

const TEMP_TABLE = pgConfig.tables.temp_data;

function getPool(client) {
    const pool = client?.db?.pool;

    if (!pool || typeof pool.query !== 'function') {
        throw createError(
            'Database unavailable',
            ErrorTypes.DATABASE,
            'The economy database is currently unavailable.'
        );
    }

    return pool;
}

function validateCooldownInput(guildId, userId, action, cooldownMs = 0) {
    const validGuildId = validateDiscordId(guildId, 'guildId');
    const validUserId = validateDiscordId(userId, 'userId');

    if (!validGuildId || !validUserId) {
        throw createError(
            'Invalid economy cooldown identifiers',
            ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.'
        );
    }

    if (
        typeof action !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(action)
    ) {
        throw createError(
            'Invalid economy cooldown action',
            ErrorTypes.VALIDATION,
            'The cooldown action is invalid.'
        );
    }

    if (
        !Number.isSafeInteger(cooldownMs) ||
        cooldownMs < 0
    ) {
        throw createError(
            'Invalid economy cooldown duration',
            ErrorTypes.VALIDATION,
            'The cooldown duration must be a non-negative whole number.'
        );
    }

    return {
        guildId: validGuildId,
        userId: validUserId,
        action,
        cooldownMs,
    };
}

function buildCooldownKey(guildId, userId, action) {
    return `economy:cooldown:${guildId}:${userId}:${action}`;
}

function getRemainingMs(expiresAt) {
    if (!expiresAt) return 0;

    const timestamp = new Date(expiresAt).getTime();

    if (!Number.isFinite(timestamp)) return 0;

    return Math.max(0, timestamp - Date.now());
}

export async function getEconomyCooldown(
    client,
    guildId,
    userId,
    action
) {
    const input = validateCooldownInput(
        guildId,
        userId,
        action
    );

    const pool = getPool(client);
    const key = buildCooldownKey(
        input.guildId,
        input.userId,
        input.action
    );

    const result = await pool.query(
        `SELECT expires_at
         FROM ${TEMP_TABLE}
         WHERE key = $1
           AND expires_at > CURRENT_TIMESTAMP
         LIMIT 1`,
        [key]
    );

    if (!result.rows.length) {
        return {
            active: false,
            remainingMs: 0,
            expiresAt: null,
        };
    }

    const expiresAt = result.rows[0].expires_at;

    return {
        active: true,
        remainingMs: getRemainingMs(expiresAt),
        expiresAt,
    };
}

export async function setEconomyCooldown(
    client,
    guildId,
    userId,
    action,
    cooldownMs
) {
    const input = validateCooldownInput(
        guildId,
        userId,
        action,
        cooldownMs
    );

    const pool = getPool(client);
    const key = buildCooldownKey(
        input.guildId,
        input.userId,
        input.action
    );

    if (input.cooldownMs === 0) {
        await pool.query(
            `DELETE FROM ${TEMP_TABLE}
             WHERE key = $1`,
            [key]
        );

        return {
            active: false,
            remainingMs: 0,
            expiresAt: null,
        };
    }

    const result = await pool.query(
        `INSERT INTO ${TEMP_TABLE}
            (key, value, expires_at, created_at)
         VALUES (
            $1,
            $2::jsonb,
            CURRENT_TIMESTAMP + ($3 * INTERVAL '1 millisecond'),
            CURRENT_TIMESTAMP
         )
         ON CONFLICT (key)
         DO UPDATE SET
            value = EXCLUDED.value,
            expires_at = EXCLUDED.expires_at
         RETURNING expires_at`,
        [
            key,
            JSON.stringify({
                type: 'economy_cooldown',
                guildId: input.guildId,
                userId: input.userId,
                action: input.action,
            }),
            input.cooldownMs,
        ]
    );

    const expiresAt = result.rows[0].expires_at;

    return {
        active: true,
        remainingMs: getRemainingMs(expiresAt),
        expiresAt,
    };
}

export async function clearEconomyCooldown(
    client,
    guildId,
    userId,
    action
) {
    const input = validateCooldownInput(
        guildId,
        userId,
        action
    );

    const pool = getPool(client);
    const key = buildCooldownKey(
        input.guildId,
        input.userId,
        input.action
    );

    const result = await pool.query(
        `DELETE FROM ${TEMP_TABLE}
         WHERE key = $1
         RETURNING key`,
        [key]
    );

    return result.rowCount > 0;
}

/**
 * Atomically checks and claims a cooldown.
 *
 * Only one simultaneous request can claim an available cooldown.
 * A rejected request does not extend or overwrite the existing cooldown.
 */
export async function consumeEconomyCooldown(
    client,
    guildId,
    userId,
    action,
    cooldownMs
) {
    const input = validateCooldownInput(
        guildId,
        userId,
        action,
        cooldownMs
    );

    if (input.cooldownMs === 0) {
        return {
            allowed: true,
            active: false,
            remainingMs: 0,
            expiresAt: null,
        };
    }

    const pool = getPool(client);
    const key = buildCooldownKey(
        input.guildId,
        input.userId,
        input.action
    );

    const result = await pool.query(
        `INSERT INTO ${TEMP_TABLE}
            (key, value, expires_at, created_at)
         VALUES (
            $1,
            $2::jsonb,
            CURRENT_TIMESTAMP + ($3 * INTERVAL '1 millisecond'),
            CURRENT_TIMESTAMP
         )
         ON CONFLICT (key)
         DO UPDATE SET
            value = EXCLUDED.value,
            expires_at = EXCLUDED.expires_at
         WHERE ${TEMP_TABLE}.expires_at IS NULL
            OR ${TEMP_TABLE}.expires_at <= CURRENT_TIMESTAMP
         RETURNING expires_at`,
        [
            key,
            JSON.stringify({
                type: 'economy_cooldown',
                guildId: input.guildId,
                userId: input.userId,
                action: input.action,
            }),
            input.cooldownMs,
        ]
    );

    if (result.rows.length > 0) {
        const expiresAt = result.rows[0].expires_at;

        return {
            allowed: true,
            active: true,
            remainingMs: getRemainingMs(expiresAt),
            expiresAt,
        };
    }

    const existing = await pool.query(
        `SELECT expires_at
         FROM ${TEMP_TABLE}
         WHERE key = $1
         LIMIT 1`,
        [key]
    );

    if (!existing.rows.length) {
        throw createError(
            'Economy cooldown could not be retrieved',
            ErrorTypes.DATABASE,
            'The cooldown could not be checked. Please try again.'
        );
    }

    const expiresAt = existing.rows[0].expires_at;
    const remainingMs = getRemainingMs(expiresAt);

    if (remainingMs <= 0) {
        throw createError(
            'Economy cooldown state changed unexpectedly',
            ErrorTypes.DATABASE,
            'The cooldown could not be confirmed. Please try again.'
        );
    }

    return {
        allowed: false,
        active: true,
        remainingMs,
        expiresAt,
    };
}

export default {
    getEconomyCooldown,
    setEconomyCooldown,
    clearEconomyCooldown,
    consumeEconomyCooldown,
};
