import { pgConfig } from '../config/database/postgres.js';
import { ensureEconomyAccount } from './economyAccountService.js';
import {
    ECONOMY_LEVEL_TITLES,
    getEconomyXpForNextLevel,
    LEVEL_GATE_OBJECTIVES,
    ECONOMY_OBJECTIVES,
    ACTION_ECONOMY_XP,
    ECONOMY_FEATURE_UNLOCKS,
    ECONOMY_TITLE_ROLE_IDS,
} from '../config/economy/progressionConfig.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';

const PROGRESS = pgConfig.tables.economy_progress;
const OBJECTIVES = pgConfig.tables.economy_objectives;
const MEMBER_OBJECTIVES = pgConfig.tables.economy_member_objectives;
const ACCOUNTS = pgConfig.tables.economy_accounts;

function integer(value, fallback = 0) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : fallback;
}

function object(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

export async function seedEconomyProgressionDefinitions(dbClient) {
    for (const objective of ECONOMY_OBJECTIVES) {
        await dbClient.query(
            `INSERT INTO ${OBJECTIVES}
                (objective_id, title, description, metric, target, reward_xp, unlock_level, active)
             VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
             ON CONFLICT (objective_id) DO UPDATE SET
                title = EXCLUDED.title,
                description = EXCLUDED.description,
                metric = EXCLUDED.metric,
                target = EXCLUDED.target,
                reward_xp = EXCLUDED.reward_xp,
                unlock_level = EXCLUDED.unlock_level,
                active = TRUE,
                updated_at = CURRENT_TIMESTAMP`,
            [objective.id, objective.title, objective.description, objective.metric,
                objective.target, objective.rewardXp, objective.unlockLevel]
        );
    }
}

export async function ensureEconomyProgressInTransaction(dbClient, guildId, userId) {
    await seedEconomyProgressionDefinitions(dbClient);
    await dbClient.query(
        `INSERT INTO ${PROGRESS} (guild_id, user_id, level, current_xp, lifetime_xp, stats)
         VALUES ($1, $2, 1, 0, 0, '{}'::jsonb)
         ON CONFLICT (guild_id, user_id) DO NOTHING`,
        [guildId, userId]
    );
    for (const objective of ECONOMY_OBJECTIVES) {
        await dbClient.query(
            `INSERT INTO ${MEMBER_OBJECTIVES}
                (guild_id, user_id, objective_id, progress)
             VALUES ($1, $2, $3, 0)
             ON CONFLICT (guild_id, user_id, objective_id) DO NOTHING`,
            [guildId, userId, objective.id]
        );
    }
}

function statsUpdatesForEvent(stats, eventType, currencyEarned, currencySpent, netWorth) {
    const next = { ...stats };
    const metricByEvent = {
        beg_reward: 'begs',
        beg_attempt: 'begs',
        search_reward: 'searches',
        tidy_reward: 'tidies',
        dig_reward: 'digs',
        hunt_observation: 'hunts',
        fish_catch: 'fishingTrips',
        scavenge_reward: 'scavenges',
        item_sale: 'sales',
        shop_purchase: 'purchases',
        equipment_upgrade: 'equipmentUpgrades',
        work_shift: 'workShifts',
        money_transfer_in: 'transfersIn',
        money_transfer_out: 'transfersOut',
    };
    const metric = metricByEvent[eventType];
    if (metric) next[metric] = integer(next[metric]) + 1;
    if (currencyEarned > 0) next.lifetimeEarned = integer(next.lifetimeEarned) + currencyEarned;
    if (currencySpent > 0) next.lifetimeSpent = integer(next.lifetimeSpent) + currencySpent;
    if (Number.isSafeInteger(netWorth) && netWorth >= 0) {
        next.netWorthPeak = Math.max(integer(next.netWorthPeak), netWorth);
    }
    return next;
}

async function refreshObjectiveProgress(dbClient, guildId, userId, stats, currentLevel) {
    let rewardXp = 0;
    const completedNow = [];
    for (const objective of ECONOMY_OBJECTIVES) {
        if (objective.unlockLevel > currentLevel) continue;
        const progress = Math.min(objective.target, Math.max(0, integer(stats[objective.metric])));
        const update = await dbClient.query(
            `UPDATE ${MEMBER_OBJECTIVES}
             SET progress = GREATEST(progress, $4),
                 completed_at = CASE
                    WHEN completed_at IS NULL AND GREATEST(progress, $4) >= $5
                    THEN CURRENT_TIMESTAMP
                    ELSE completed_at
                 END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2 AND objective_id = $3
             RETURNING objective_id, progress, completed_at`,
            [guildId, userId, objective.id, progress, objective.target]
        );
        const row = update.rows[0];
        if (row?.completed_at) {
            const prior = await dbClient.query(
                `SELECT claimed_at FROM ${MEMBER_OBJECTIVES}
                 WHERE guild_id = $1 AND user_id = $2 AND objective_id = $3`,
                [guildId, userId, objective.id]
            );
            // Reward only in the transaction that first crosses the target.
            if (Number(row.progress) >= objective.target && row.completed_at && !prior.rows[0]?.claimed_at) {
                const claim = await dbClient.query(
                    `UPDATE ${MEMBER_OBJECTIVES}
                     SET claimed_at = CURRENT_TIMESTAMP
                     WHERE guild_id = $1 AND user_id = $2 AND objective_id = $3
                       AND completed_at IS NOT NULL AND claimed_at IS NULL
                     RETURNING objective_id`,
                    [guildId, userId, objective.id]
                );
                if (claim.rows.length) {
                    rewardXp += objective.rewardXp;
                    completedNow.push(objective.id);
                }
            }
        }
    }
    return { rewardXp, completedNow };
}

async function getCompletedObjectiveIds(dbClient, guildId, userId) {
    const result = await dbClient.query(
        `SELECT objective_id FROM ${MEMBER_OBJECTIVES}
         WHERE guild_id = $1 AND user_id = $2 AND completed_at IS NOT NULL`,
        [guildId, userId]
    );
    return new Set(result.rows.map((row) => row.objective_id));
}

/**
 * Update Economy Level and objective progress inside the caller's transaction.
 * It must never be used to modify Server XP or the existing user_levels table.
 */
export async function recordProgressEventInTransaction(
    dbClient,
    guildId,
    userId,
    eventType,
    { currencyEarned = 0, currencySpent = 0 } = {}
) {
    if (typeof eventType !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(eventType)) {
        throw createError('Invalid progression event', ErrorTypes.VALIDATION,
            'This progression update could not be validated.');
    }
    const earned = integer(currencyEarned);
    const spent = integer(currencySpent);
    if (earned < 0 || spent < 0) {
        throw createError('Invalid progression currency delta', ErrorTypes.VALIDATION,
            'Progression currency totals cannot be negative.');
    }

    await ensureEconomyProgressInTransaction(dbClient, guildId, userId);
    const locked = await dbClient.query(
        `SELECT level, current_xp, lifetime_xp, stats
         FROM ${PROGRESS}
         WHERE guild_id = $1 AND user_id = $2
         FOR UPDATE`,
        [guildId, userId]
    );
    if (!locked.rows.length) {
        throw createError('Economy progress record missing', ErrorTypes.DATABASE,
            'Your Economy Level progress could not be loaded.');
    }

    const current = locked.rows[0];
    const currentLevel = Math.max(1, Math.min(15, integer(current.level, 1)));
    const stats = statsUpdatesForEvent(object(current.stats), eventType, earned, spent, null);
    const worthResult = await dbClient.query(
        `SELECT pouch_balance + bank_balance AS net_worth
         FROM ${ACCOUNTS}
         WHERE guild_id = $1 AND user_id = $2`,
        [guildId, userId]
    );
    const netWorth = integer(worthResult.rows[0]?.net_worth);
    stats.netWorthPeak = Math.max(integer(stats.netWorthPeak), netWorth);

    const objectiveResult = await refreshObjectiveProgress(
        dbClient, guildId, userId, stats, currentLevel
    );
    const actionXp = integer(ACTION_ECONOMY_XP[eventType]);
    const awardedXp = actionXp + objectiveResult.rewardXp;
    let level = currentLevel;
    let currentXp = integer(current.current_xp) + awardedXp;
    const completedIds = await getCompletedObjectiveIds(dbClient, guildId, userId);
    const levelsGained = [];

    while (level < 15) {
        const required = getEconomyXpForNextLevel(level);
        if (currentXp < required) break;
        const nextLevel = level + 1;
        const requiredObjectives = LEVEL_GATE_OBJECTIVES[nextLevel] || [];
        if (requiredObjectives.some((id) => !completedIds.has(id))) break;
        currentXp -= required;
        level = nextLevel;
        levelsGained.push(level);
    }

    await dbClient.query(
        `UPDATE ${PROGRESS}
         SET level = $3,
             current_xp = $4,
             lifetime_xp = lifetime_xp + $5,
             stats = $6::jsonb,
             updated_at = CURRENT_TIMESTAMP
         WHERE guild_id = $1 AND user_id = $2`,
        [guildId, userId, level, currentXp, awardedXp, JSON.stringify(stats)]
    );

    return {
        level,
        previousLevel: currentLevel,
        currentXp,
        xpAwarded: awardedXp,
        actionXp,
        objectiveXp: objectiveResult.rewardXp,
        objectivesCompleted: objectiveResult.completedNow,
        levelsGained,
        stats,
    };
}

export async function getEconomyProgress(client, guildId, userId) {
    await ensureEconomyAccount(client, guildId, userId);
    const pool = client?.db?.pool;
    if (!pool?.connect) {
        throw createError('Database unavailable', ErrorTypes.DATABASE,
            'Economy progression is temporarily unavailable.');
    }
    const dbClient = await pool.connect();
    try {
        await dbClient.query('BEGIN');
        await ensureEconomyProgressInTransaction(dbClient, String(guildId), String(userId));
        const progressResult = await dbClient.query(
            `SELECT level, current_xp, lifetime_xp, stats
             FROM ${PROGRESS}
             WHERE guild_id = $1 AND user_id = $2`,
            [String(guildId), String(userId)]
        );
        const objectivesResult = await dbClient.query(
            `SELECT o.objective_id, o.title, o.description, o.metric, o.target,
                    o.reward_xp, o.unlock_level, m.progress, m.completed_at, m.claimed_at
             FROM ${OBJECTIVES} o
             JOIN ${MEMBER_OBJECTIVES} m
               ON m.objective_id = o.objective_id
             WHERE m.guild_id = $1 AND m.user_id = $2 AND o.active = TRUE
             ORDER BY o.unlock_level, o.objective_id`,
            [String(guildId), String(userId)]
        );
        await dbClient.query('COMMIT');
        const row = progressResult.rows[0];
        const level = integer(row.level, 1);
        return {
            level,
            title: ECONOMY_LEVEL_TITLES[level - 1] || ECONOMY_LEVEL_TITLES[0],
            currentXp: integer(row.current_xp),
            lifetimeXp: integer(row.lifetime_xp),
            nextLevelXp: getEconomyXpForNextLevel(level),
            progressPercent: getEconomyXpForNextLevel(level) > 0
                ? Math.min(100, Math.floor(integer(row.current_xp) / getEconomyXpForNextLevel(level) * 100))
                : 100,
            stats: object(row.stats),
            objectives: objectivesResult.rows.map((item) => ({
                id: item.objective_id,
                title: item.title,
                description: item.description,
                metric: item.metric,
                target: integer(item.target),
                progress: Math.min(integer(item.target), integer(item.progress)),
                completed: Boolean(item.completed_at),
                rewardXp: integer(item.reward_xp),
                unlockLevel: integer(item.unlock_level, 1),
            })),
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}


/** Enforce server-side Economy Level feature requirements. */
export async function assertEconomyFeatureUnlocked(client, guildId, userId, featureKey) {
    const requiredLevel = ECONOMY_FEATURE_UNLOCKS[featureKey];
    if (!Number.isSafeInteger(requiredLevel) || requiredLevel < 1) return null;
    const progress = await getEconomyProgress(client, guildId, userId);
    if (progress.level < requiredLevel) {
        throw createError(
            'Economy feature locked',
            ErrorTypes.USER_INPUT,
            `This feature unlocks at Economy Level ${requiredLevel}. Your current Economy Level is ${progress.level} (${progress.title}).`,
            { featureKey, requiredLevel, currentLevel: progress.level }
        );
    }
    return progress;
}

/**
 * Assign an optional Economy title role when its ID is configured. This is
 * intentionally separate from the existing XP-level role service.
 */
export async function syncEconomyTitleRole(guild, member, economyLevel) {
    const level = Math.max(1, Math.min(15, integer(economyLevel, 1)));
    const roleId = ECONOMY_TITLE_ROLE_IDS[level];
    if (!roleId || !guild || !member) return { assigned: false, reason: 'not_configured' };
    const role = guild.roles.cache.get(String(roleId));
    if (!role) return { assigned: false, reason: 'role_missing' };
    const me = guild.members.me;
    if (!me || role.position >= me.roles.highest.position) {
        return { assigned: false, reason: 'role_hierarchy' };
    }
    try {
        if (!member.roles.cache.has(role.id)) {
            await member.roles.add(role, `Lounge Staff Economy Level ${level} title`);
        }
        return { assigned: true, roleId: role.id };
    } catch (error) {
        return { assigned: false, reason: 'discord_error', error: error.message };
    }
}

export default {
    seedEconomyProgressionDefinitions,
    ensureEconomyProgressInTransaction,
    recordProgressEventInTransaction,
    getEconomyProgress,
    assertEconomyFeatureUnlocked,
    syncEconomyTitleRole,
};
