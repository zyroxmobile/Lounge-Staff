import { pgConfig } from '../config/database/postgres.js';
import { ensureEconomyAccount } from './economyAccountService.js';
import {
    EMPLOYMENT_SETTINGS,
    EMPLOYMENT_TIERS,
    ALL_JOBS,
    getJob,
} from '../config/economy/employmentConfig.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import {
    getInventory,
    getInventoryDetailsForUpdate,
    applyInventoryChangesInTransaction,
    applyInventoryStateChangesInTransaction,
} from './economyInventoryService.js';
import { recordProgressEventInTransaction } from './economyProgressionService.js';
import { addXp } from './leveling/xpSystem.js';
import { logger } from '../utils/logger.js';

const ACCOUNTS = pgConfig.tables.economy_accounts;
const JOBS = pgConfig.tables.economy_jobs;
const EMPLOYMENT = pgConfig.tables.economy_employment;
const HISTORY = pgConfig.tables.economy_work_history;
const PROGRESS = pgConfig.tables.economy_progress;
const LEVELS = pgConfig.tables.user_levels;
const LEDGER = pgConfig.tables.economy_transactions;

function getPool(client) {
    const pool = client?.db?.pool;
    if (!pool?.connect || !pool?.query) {
        throw createError('Database unavailable', ErrorTypes.DATABASE,
            'Employment services are temporarily unavailable.');
    }
    return pool;
}

function safeInt(value, fallback = 0) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : fallback;
}

function weekStartUtc(date = new Date()) {
    const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const weekday = d.getUTCDay();
    d.setUTCDate(d.getUTCDate() - ((weekday + 6) % 7));
    return d.toISOString().slice(0, 10);
}

async function seedJobDefinitions(dbClient) {
    for (const job of ALL_JOBS) {
        await dbClient.query(
            `INSERT INTO ${JOBS}
                (job_id, tier, title, description, salary_min, salary_max,
                 min_server_level, min_economy_level, required_lifetime_shifts, active)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)
             ON CONFLICT (job_id) DO UPDATE SET
                tier = EXCLUDED.tier,
                title = EXCLUDED.title,
                description = EXCLUDED.description,
                salary_min = EXCLUDED.salary_min,
                salary_max = EXCLUDED.salary_max,
                min_server_level = EXCLUDED.min_server_level,
                min_economy_level = EXCLUDED.min_economy_level,
                required_lifetime_shifts = EXCLUDED.required_lifetime_shifts,
                active = TRUE,
                updated_at = CURRENT_TIMESTAMP`,
            [
                job.id,
                job.tier,
                job.title,
                job.description,
                job.salaryMin,
                job.salaryMax,
                job.minServerLevel,
                job.minEconomyLevel,
                job.requiredLifetimeShifts,
            ]
        );
    }
}

async function ensureEmploymentRow(dbClient, guildId, userId, weekStart) {
    await dbClient.query(
        `INSERT INTO ${EMPLOYMENT}
            (guild_id, user_id, tier, status, total_shifts, weekly_shifts, week_start)
         VALUES ($1, $2, 1, 'inactive', 0, 0, $3::date)
         ON CONFLICT (guild_id, user_id) DO NOTHING`,
        [guildId, userId, weekStart]
    );
}

async function getProgressionRequirements(dbClient, guildId, userId) {
    const [server, economy] = await Promise.all([
        dbClient.query(
            `SELECT level FROM ${LEVELS}
             WHERE guild_id = $1 AND user_id = $2 LIMIT 1`,
            [guildId, userId]
        ),
        dbClient.query(
            `SELECT level FROM ${PROGRESS}
             WHERE guild_id = $1 AND user_id = $2 LIMIT 1`,
            [guildId, userId]
        ),
    ]);

    return {
        serverLevel: safeInt(server.rows[0]?.level),
        economyLevel: safeInt(economy.rows[0]?.level, 1),
    };
}

async function rollEmploymentWeek(dbClient, guildId, userId, row, now = new Date()) {
    const currentWeek = weekStartUtc(now);
    const oldWeek = String(row.week_start || currentWeek).slice(0, 10);
    const weekChanged = oldWeek < currentWeek;

    let status = row.status;
    let warningAt = row.warning_at;
    let graceUntil = row.grace_until;
    const completed = safeInt(row.weekly_shifts);
    let statusChanged = false;

    // Completing the weekly target during a warning grace period restores good standing.
    if (status === 'warning' && completed >= EMPLOYMENT_SETTINGS.weeklyTarget) {
        status = 'active';
        warningAt = null;
        graceUntil = null;
        statusChanged = true;
    }

    // Grace expiry is checked on every employment read/action, not only at a week boundary.
    if (
        status === 'warning' &&
        graceUntil &&
        new Date(graceUntil).getTime() <= now.getTime()
    ) {
        status = 'suspended';
        statusChanged = true;
    }

    if (weekChanged && status === 'active' && completed < EMPLOYMENT_SETTINGS.weeklyTarget) {
        status = 'warning';
        warningAt = now;
        graceUntil = new Date(now.getTime() + EMPLOYMENT_SETTINGS.gracePeriodMs);
        statusChanged = true;
    }

    if (!weekChanged && !statusChanged) return row;

    const updated = await dbClient.query(
        `UPDATE ${EMPLOYMENT}
         SET status = $3,
             weekly_shifts = CASE WHEN $4 THEN 0 ELSE weekly_shifts END,
             week_start = CASE WHEN $4 THEN $5::date ELSE week_start END,
             warning_at = $6,
             grace_until = $7,
             promotion_available = CASE WHEN $4 THEN FALSE ELSE promotion_available END,
             updated_at = CURRENT_TIMESTAMP
         WHERE guild_id = $1 AND user_id = $2
         RETURNING *`,
        [guildId, userId, status, weekChanged, currentWeek, warningAt, graceUntil]
    );

    return updated.rows[0] || row;
}

export async function getEmployment(client, guildId, userId) {
    await ensureEconomyAccount(client, guildId, userId);

    const pool = getPool(client);
    await seedJobDefinitions(pool);

    const weekStart = weekStartUtc();
    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        await ensureEmploymentRow(
            dbClient,
            String(guildId),
            String(userId),
            weekStart
        );

        const result = await dbClient.query(
            `SELECT e.*, j.title AS job_title, j.description AS job_description,
                    j.salary_min, j.salary_max, j.tier AS job_tier
             FROM ${EMPLOYMENT} e
             LEFT JOIN ${JOBS} j ON j.job_id = e.job_id
             WHERE e.guild_id = $1 AND e.user_id = $2
             FOR UPDATE OF e`,
            [String(guildId), String(userId)]
        );

        await rollEmploymentWeek(
            dbClient,
            String(guildId),
            String(userId),
            result.rows[0]
        );

        const refreshed = await dbClient.query(
            `SELECT e.*, j.title AS job_title, j.description AS job_description,
                    j.salary_min, j.salary_max, j.tier AS job_tier
             FROM ${EMPLOYMENT} e
             LEFT JOIN ${JOBS} j ON j.job_id = e.job_id
             WHERE e.guild_id = $1 AND e.user_id = $2`,
            [String(guildId), String(userId)]
        );

        await dbClient.query('COMMIT');
        return refreshed.rows[0] || result.rows[0];
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export async function listEligibleJobs(client, guildId, userId) {
    await ensureEconomyAccount(client, guildId, userId);
    await getEmployment(client, guildId, userId);

    const pool = getPool(client);
    await seedJobDefinitions(pool);

    const [employmentResult, requirementResult] = await Promise.all([
        pool.query(
            `SELECT * FROM ${EMPLOYMENT}
             WHERE guild_id = $1 AND user_id = $2`,
            [guildId, userId]
        ),
        (async () => {
            const [server, economy] = await Promise.all([
                pool.query(
                    `SELECT level FROM ${LEVELS}
                     WHERE guild_id = $1 AND user_id = $2`,
                    [guildId, userId]
                ),
                pool.query(
                    `SELECT level FROM ${PROGRESS}
                     WHERE guild_id = $1 AND user_id = $2`,
                    [guildId, userId]
                ),
            ]);

            return {
                serverLevel: safeInt(server.rows[0]?.level),
                economyLevel: safeInt(economy.rows[0]?.level, 1),
            };
        })(),
    ]);

    const employment = employmentResult.rows[0] || {
        tier: 1,
        total_shifts: 0,
        status: 'inactive',
        promotion_available: false,
    };

    const jobsResult = await pool.query(
        `SELECT * FROM ${JOBS}
         WHERE active = TRUE
         ORDER BY tier, title`
    );

    return jobsResult.rows.map((job) => {
        const suspended = employment.status === 'suspended';

        const nextTierAllowed = suspended
            ? Number(job.tier) === 1
            : Number(job.tier) <= Number(employment.tier) ||
              (
                  Number(job.tier) === Number(employment.tier) + 1 &&
                  employment.promotion_available === true
              );

        const requirementsMet =
            requirementResult.serverLevel >= Number(job.min_server_level) &&
            requirementResult.economyLevel >= Number(job.min_economy_level) &&
            Number(employment.total_shifts || 0) >= Number(job.required_lifetime_shifts);

        const employmentAllowsApplication =
            !['active', 'warning'].includes(employment.status);

        const promotionAllowsApplication =
            ['active', 'warning'].includes(employment.status) &&
            employment.promotion_available === true &&
            Number(job.tier) === Number(employment.tier) + 1;

        return {
            id: job.job_id,
            title: job.title,
            tier: Number(job.tier),
            description: job.description,
            salaryMin: Number(job.salary_min),
            salaryMax: Number(job.salary_max),
            minServerLevel: Number(job.min_server_level),
            minEconomyLevel: Number(job.min_economy_level),
            requiredLifetimeShifts: Number(job.required_lifetime_shifts),
            eligible: requirementsMet &&
                nextTierAllowed &&
                (employmentAllowsApplication || promotionAllowsApplication),
        };
    });
}

export async function applyForJob(client, guildId, userId, jobId) {
    const job = getJob(jobId);

    if (!job) {
        throw createError(
            'Unknown job',
            ErrorTypes.USER_INPUT,
            'Choose a job from the available employment list.'
        );
    }

    await ensureEconomyAccount(client, guildId, userId);

    const pool = getPool(client);
    await seedJobDefinitions(pool);

    const dbClient = await pool.connect();

    try {
        await dbClient.query('BEGIN');

        await ensureEmploymentRow(
            dbClient,
            String(guildId),
            String(userId),
            weekStartUtc()
        );

        const locked = await dbClient.query(
            `SELECT * FROM ${EMPLOYMENT}
             WHERE guild_id = $1 AND user_id = $2
             FOR UPDATE`,
            [String(guildId), String(userId)]
        );

        const employment = await rollEmploymentWeek(
            dbClient,
            String(guildId),
            String(userId),
            locked.rows[0]
        );

        const currentlyEmployed =
            ['active', 'warning'].includes(employment.status) &&
            Boolean(employment.job_id);

        const isPromotionApplication =
            currentlyEmployed &&
            employment.promotion_available === true &&
            job.tier === Number(employment.tier) + 1;

        if (currentlyEmployed && !isPromotionApplication) {
            throw createError(
                'Already employed',
                ErrorTypes.USER_INPUT,
                `You are already working as ${getJob(employment.job_id)?.title || employment.job_id}. You may apply directly for the next tier after qualifying for the promotion assessment.`
            );
        }

        const wasSuspended = employment.status === 'suspended';

        if (wasSuspended && job.tier !== 1) {
            throw createError(
                'Employment suspended',
                ErrorTypes.USER_INPUT,
                'After a suspension, reapplication starts at Entry tier. Your lifetime shifts, Economy Level, Server XP and Crystals are preserved.'
            );
        }

        const requirements = await getProgressionRequirements(
            dbClient,
            String(guildId),
            String(userId)
        );

        const totalShifts = safeInt(employment.total_shifts);
        const currentTier = wasSuspended ? 1 : safeInt(employment.tier, 1);

        const sameOrLowerTier =
            !isPromotionApplication && job.tier <= currentTier;

        const nextTier =
            !wasSuspended &&
            job.tier === currentTier + 1 &&
            employment.promotion_available === true;

        if (!sameOrLowerTier && !nextTier) {
            throw createError(
                'Promotion assessment required',
                ErrorTypes.USER_INPUT,
                'You must qualify for the next-tier promotion assessment before applying to that tier.'
            );
        }

        if (
            requirements.serverLevel < job.minServerLevel ||
            requirements.economyLevel < job.minEconomyLevel ||
            totalShifts < job.requiredLifetimeShifts
        ) {
            throw createError(
                'Job requirements not met',
                ErrorTypes.USER_INPUT,
                `${job.title} requires Server Level ${job.minServerLevel}, Economy Level ${job.minEconomyLevel}, and ${job.requiredLifetimeShifts} lifetime shifts. Your current values are Server Level ${requirements.serverLevel}, Economy Level ${requirements.economyLevel}, and ${totalShifts} shifts.`
            );
        }

        const update = await dbClient.query(
            `UPDATE ${EMPLOYMENT}
             SET job_id = $3,
                 tier = $4,
                 status = 'active',
                 promotion_available = FALSE,
                 warning_at = NULL,
                 grace_until = NULL,
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2
             RETURNING *`,
            [String(guildId), String(userId), job.id, job.tier]
        );

        await dbClient.query('COMMIT');
        return { employment: update.rows[0], job };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export async function resignFromJob(client, guildId, userId) {
    await ensureEconomyAccount(client, guildId, userId);

    const pool = getPool(client);
    const result = await pool.query(
        `UPDATE ${EMPLOYMENT}
         SET job_id = NULL,
             status = 'inactive',
             updated_at = CURRENT_TIMESTAMP
         WHERE guild_id = $1 AND user_id = $2
           AND status IN ('active', 'warning')
         RETURNING *`,
        [guildId, userId]
    );

    if (!result.rows.length) {
        throw createError(
            'No active employment',
            ErrorTypes.USER_INPUT,
            'You do not currently have an active job to resign from.'
        );
    }

    return result.rows[0];
}

export async function getWorkHistory(client, guildId, userId, limit = 10) {
    const safeLimit = Math.min(25, Math.max(1, safeInt(limit, 10)));
    const pool = getPool(client);

    const result = await pool.query(
        `SELECT h.id, h.job_id, j.title AS job_title, h.salary, h.server_xp,
                h.weekly_shift_number, h.performance_bonus, h.created_at, h.outcome
         FROM ${HISTORY} h
         LEFT JOIN ${JOBS} j ON j.job_id = h.job_id
         WHERE h.guild_id = $1 AND h.user_id = $2
         ORDER BY h.created_at DESC
         LIMIT $3`,
        [guildId, userId, safeLimit]
    );

    return result.rows;
}

export async function completeEmploymentShift(client, guild, member, idempotencyKey) {
    const guildId = String(guild?.id || '');
    const userId = String(member?.user?.id || member?.id || '');

    if (
        !guildId ||
        !userId ||
        typeof idempotencyKey !== 'string' ||
        !idempotencyKey.length ||
        idempotencyKey.length > 128
    ) {
        throw createError(
            'Invalid shift request',
            ErrorTypes.VALIDATION,
            'This work shift could not be validated.'
        );
    }

    await ensureEconomyAccount(client, guildId, userId);
    await getInventory(client, guildId, userId);

    const pool = getPool(client);
    await seedJobDefinitions(pool);

    const dbClient = await pool.connect();
    let receipt;

    try {
        await dbClient.query('BEGIN');

        const account = await dbClient.query(
            `SELECT pouch_balance, bank_balance
             FROM ${ACCOUNTS}
             WHERE guild_id = $1 AND user_id = $2
             FOR UPDATE`,
            [guildId, userId]
        );

        if (!account.rows.length) {
            throw createError(
                'Account not found',
                ErrorTypes.DATABASE,
                'Your Crystal account could not be loaded.'
            );
        }

        const duplicate = await dbClient.query(
            `SELECT id, salary, server_xp, outcome, server_xp_awarded
             FROM ${HISTORY}
             WHERE guild_id = $1 AND idempotency_key = $2
             LIMIT 1`,
            [guildId, idempotencyKey]
        );

        if (duplicate.rows.length) {
            const row = duplicate.rows[0];

            receipt = {
                ...objectJson(row.outcome),
                duplicate: true,
                historyId: row.id,
                earned: Number(row.salary),
                serverXp: Number(row.server_xp),
                serverXpAwarded: Boolean(row.server_xp_awarded),
                newPouchBalance: Number(account.rows[0].pouch_balance),
            };

            await dbClient.query('COMMIT');
        } else {
            await ensureEmploymentRow(dbClient, guildId, userId, weekStartUtc());

            const employmentResult = await dbClient.query(
                `SELECT * FROM ${EMPLOYMENT}
                 WHERE guild_id = $1 AND user_id = $2
                 FOR UPDATE`,
                [guildId, userId]
            );

            const employment = await rollEmploymentWeek(
                dbClient,
                guildId,
                userId,
                employmentResult.rows[0]
            );

            if (!['active', 'warning'].includes(employment.status) || !employment.job_id) {
                throw createError(
                    'No active job',
                    ErrorTypes.USER_INPUT,
                    'You need an active job before you can work a shift. Use `/work apply` first.'
                );
            }

            const jobResult = await dbClient.query(
                `SELECT * FROM ${JOBS}
                 WHERE job_id = $1 AND active = TRUE`,
                [employment.job_id]
            );

            const job = jobResult.rows[0];

            if (!job) {
                throw createError(
                    'Job definition missing',
                    ErrorTypes.DATABASE,
                    'Your current job is unavailable. Please reapply from the job list.'
                );
            }

            const now = new Date();
            const lastShift = employment.last_shift_at
                ? new Date(employment.last_shift_at).getTime()
                : 0;
            const cooldownRemaining =
                lastShift + EMPLOYMENT_SETTINGS.shiftCooldownMs - now.getTime();

            const inventoryDetails = await getInventoryDetailsForUpdate(
                dbClient,
                guildId,
                userId
            );

            const shiftBonusPass = inventoryDetails.extra_work;
            const usesShiftBonusPass = Boolean(
                shiftBonusPass && shiftBonusPass.quantity > 0
            );

            // The roadmap's 12-hour maximum is strict. Consumables may add a
            // small performance bonus, but never bypass the shift interval.
            if (cooldownRemaining > 0) {
                throw createError(
                    'Shift cooldown active',
                    ErrorTypes.RATE_LIMIT,
                    `Your next employment shift is available <t:${Math.ceil((lastShift + EMPLOYMENT_SETTINGS.shiftCooldownMs) / 1000)}:R>.`,
                    { remainingMs: cooldownRemaining }
                );
            }

            const weeklyShiftNumber = safeInt(employment.weekly_shifts) + 1;
            const baseSalary = Number(job.salary_min) + Math.floor(
                Math.random() * (Number(job.salary_max) - Number(job.salary_min) + 1)
            );

            const weeklyBonus =
                weeklyShiftNumber === EMPLOYMENT_SETTINGS.weeklyBonusTarget
                    ? Math.floor(baseSalary * EMPLOYMENT_SETTINGS.weeklyBonusRate)
                    : 0;

            const laptop = inventoryDetails.laptop;
            const laptopEquipped = Boolean(
                laptop?.itemState?.equipped &&
                (laptop.itemState.durability == null ||
                    Number(laptop.itemState.durability) > 0)
            );

            const laptopBonus = laptopEquipped
                ? Math.floor((baseSalary + weeklyBonus) * 0.5)
                : 0;

            const shiftPassBonus = usesShiftBonusPass
                ? Math.floor((baseSalary + weeklyBonus + laptopBonus) * 0.1)
                : 0;

            const salary = baseSalary + weeklyBonus + laptopBonus + shiftPassBonus;

            if (
                !Number.isSafeInteger(salary) ||
                salary <= 0 ||
                salary > Number.MAX_SAFE_INTEGER
            ) {
                throw createError(
                    'Invalid employment salary',
                    ErrorTypes.VALIDATION,
                    'The calculated shift salary is invalid.'
                );
            }

            const serverXp = EMPLOYMENT_SETTINGS.serverXpPerShift;
            const ledger = await dbClient.query(
                `INSERT INTO ${LEDGER}
                    (guild_id, user_id, transaction_type, amount, balance_type,
                     description, idempotency_key)
                 VALUES ($1, $2, 'work_shift', $3, 'pouch', $4, $5)
                 ON CONFLICT (guild_id, idempotency_key)
                 WHERE idempotency_key IS NOT NULL
                 DO NOTHING
                 RETURNING id`,
                [
                    guildId,
                    userId,
                    salary,
                    `Employment shift: ${job.title}; base=${baseSalary}; weekly_bonus=${weeklyBonus}; laptop_bonus=${laptopBonus}; shift_pass_bonus=${shiftPassBonus}`,
                    idempotencyKey,
                ]
            );

            if (!ledger.rows.length) {
                throw createError(
                    'Duplicate shift',
                    ErrorTypes.VALIDATION,
                    'This shift interaction was already processed.'
                );
            }

            const balanceUpdate = await dbClient.query(
                `UPDATE ${ACCOUNTS}
                 SET pouch_balance = pouch_balance + $3,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE guild_id = $1 AND user_id = $2
                 RETURNING pouch_balance, bank_balance`,
                [guildId, userId, salary]
            );

            const inventoryChanges = [];

            if (usesShiftBonusPass) {
                inventoryChanges.push({
                    itemId: 'extra_work',
                    quantityDelta: -1,
                });
            }

            if (inventoryChanges.length) {
                await applyInventoryChangesInTransaction(
                    dbClient,
                    guildId,
                    userId,
                    inventoryChanges
                );
            }

            if (laptopEquipped && laptop.itemState.durability != null) {
                const durability = Math.max(
                    0,
                    Number(laptop.itemState.durability) - 1
                );

                await applyInventoryStateChangesInTransaction(
                    dbClient,
                    guildId,
                    userId,
                    [{
                        itemId: 'laptop',
                        patch: {
                            durability,
                            ...(durability === 0 ? { equipped: false } : {}),
                        },
                    }]
                );
            }

            const totalShifts = safeInt(employment.total_shifts) + 1;
            const weeklyShifts = weeklyShiftNumber;
            const requirements = await getProgressionRequirements(
                dbClient,
                guildId,
                userId
            );
            const nextTierJobs = ALL_JOBS.filter(
                (candidate) => candidate.tier === Number(job.tier) + 1
            );

            const promotionAvailable =
                Number(job.tier) < 5 &&
                weeklyShifts >= EMPLOYMENT_SETTINGS.promotionAssessmentTarget &&
                nextTierJobs.some((candidate) =>
                    totalShifts >= candidate.requiredLifetimeShifts &&
                    requirements.serverLevel >= candidate.minServerLevel &&
                    requirements.economyLevel >= candidate.minEconomyLevel
                );

            const nextStatus =
                employment.status === 'warning' &&
                weeklyShifts >= EMPLOYMENT_SETTINGS.weeklyTarget
                    ? 'active'
                    : employment.status;

            await dbClient.query(
                `UPDATE ${EMPLOYMENT}
                 SET total_shifts = $3,
                     weekly_shifts = $4,
                     status = $5,
                     last_shift_at = $6,
                     promotion_available = $7,
                     warning_at = CASE WHEN $5 = 'active' THEN NULL ELSE warning_at END,
                     grace_until = CASE WHEN $5 = 'active' THEN NULL ELSE grace_until END,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE guild_id = $1 AND user_id = $2`,
                [
                    guildId,
                    userId,
                    totalShifts,
                    weeklyShifts,
                    nextStatus,
                    now,
                    promotionAvailable,
                ]
            );

            receipt = {
                jobId: job.job_id,
                jobTitle: job.title,
                tier: Number(job.tier),
                tierTitle: EMPLOYMENT_TIERS[Number(job.tier) - 1]?.title || 'Employment',
                baseSalary,
                weeklyBonus,
                laptopBonus,
                shiftPassBonus,
                earned: salary,
                serverXp,
                weeklyShiftNumber,
                totalShifts,
                weeklyTarget: EMPLOYMENT_SETTINGS.weeklyTarget,
                bonusTarget: EMPLOYMENT_SETTINGS.weeklyBonusTarget,
                promotionAssessmentTarget: EMPLOYMENT_SETTINGS.promotionAssessmentTarget,
                promotionAvailable,
                shiftBonusPassUsed: Boolean(usesShiftBonusPass),
                laptopUsed: laptopEquipped,
                nextShiftAt: now.getTime() + EMPLOYMENT_SETTINGS.shiftCooldownMs,
                completedAt: now.toISOString(),
            };

            const history = await dbClient.query(
                `INSERT INTO ${HISTORY}
                    (guild_id, user_id, job_id, idempotency_key, salary, server_xp,
                     weekly_shift_number, performance_bonus, outcome)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
                 RETURNING id`,
                [
                    guildId,
                    userId,
                    job.job_id,
                    idempotencyKey,
                    salary,
                    serverXp,
                    weeklyShiftNumber,
                    weeklyBonus + laptopBonus + shiftPassBonus,
                    JSON.stringify(receipt),
                ]
            );

            await recordProgressEventInTransaction(
                dbClient,
                guildId,
                userId,
                'work_shift',
                { currencyEarned: salary }
            );

            await dbClient.query('COMMIT');

            receipt.historyId = history.rows[0].id;
            receipt.newPouchBalance = Number(balanceUpdate.rows[0].pouch_balance);
        }
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }

    // Existing Server Level XP is awarded through the existing XP service.
    // The work event is not counted in message/reaction/voice period totals.
    let serverXpAwarded = Boolean(receipt?.serverXpAwarded);

    try {
        if (
            !serverXpAwarded &&
            guild &&
            member &&
            receipt?.serverXp > 0 &&
            receipt?.historyId
        ) {
            const xpResult = await addXp(
                client,
                guild,
                member,
                receipt.serverXp,
                {
                    source: 'work',
                    eventKey: `employment-work:${receipt.historyId}`,
                    announce: false,
                }
            );

            serverXpAwarded = Boolean(xpResult);

            if (serverXpAwarded) {
                await pool.query(
                    `UPDATE ${HISTORY}
                     SET server_xp_awarded = TRUE
                     WHERE id = $1`,
                    [receipt.historyId]
                );
            }
        }
    } catch (error) {
        logger.error('[EMPLOYMENT] Server XP award failed after shift commit', {
            guildId,
            userId,
            historyId: receipt?.historyId,
            error: error.message,
        });
    }

    return {
        duplicate: Boolean(receipt?.duplicate),
        ...receipt,
        serverXpAwarded,
    };
}

function objectJson(value) {
    if (value && typeof value === 'object') return value;

    if (typeof value === 'string') {
        try {
            return JSON.parse(value);
        } catch {
            return {};
        }
    }

    return {};
}

export default {
    getEmployment,
    listEligibleJobs,
    applyForJob,
    resignFromJob,
    getWorkHistory,
    completeEmploymentShift,
};
