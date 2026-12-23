// leveling.js

import { EmbedBuilder } from 'discord.js';
import { logger } from '../../utils/logger.js';
import { getGuildConfig, setGuildConfig } from '../config/guildConfig.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import { getUserLevelKey, getUserLevelPrefix } from '../../utils/database/keys.js';
import { botConfig } from '../../config/bot.js';
import { Mutex } from '../../utils/mutex.js';
import { getGuildActivityStats } from './activityStats.js';
import {
  XP_CURVES,
  normalizeCurveConfig,
  getXpForLevel as getCurveXpForLevel,
  getLevelProgress,
} from './xpCurve.js';

export { XP_CURVES, normalizeCurveConfig, getLevelProgress };

const BASE_XP = 100;
const MAX_LEVEL = 1000;
const MIN_LEVEL = 0;
const EMERALD_COLOR = '#2ECC71';
const ROYAL_COLOR = botConfig.embeds?.colors?.primary || EMERALD_COLOR;

export function normalizeRoleRewardRules(rawRules, legacyRoleRewards = {}) {
  const rules = [];
  const seen = new Set();

  const pushRule = (rule) => {
    if (!rule || typeof rule !== 'object') return;

    const roleId = String(rule.roleId || '').trim();
    const level = Math.max(
      1,
      Math.min(Number(rule.level) || 0, MAX_LEVEL)
    );

    if (!roleId || level < 1) return;

    const stackable =
      rule.stackable !== undefined
        ? Boolean(rule.stackable)
        : true;

    const removePrevious = Boolean(rule.removePrevious);
    const key = `${level}:${roleId}`;

    if (seen.has(key)) return;

    seen.add(key);

    rules.push({
      level,
      roleId,
      stackable,
      removePrevious,
    });
  };

  if (Array.isArray(rawRules)) {
    for (const entry of rawRules) pushRule(entry);
  } else if (rawRules && typeof rawRules === 'object') {
    for (const [levelKey, value] of Object.entries(rawRules)) {
      const level = Number(levelKey);

      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string') {
            pushRule({
              level,
              roleId: item,
              stackable: true,
              removePrevious: false,
            });
          } else if (item && typeof item === 'object') {
            pushRule({
              ...item,
              level: item.level ?? level,
            });
          }
        }
      } else if (typeof value === 'string') {
        pushRule({
          level,
          roleId: value,
          stackable: true,
          removePrevious: false,
        });
      } else if (value && typeof value === 'object') {
        pushRule({
          ...value,
          level: value.level ?? level,
        });
      }
    }
  }

  if (
    rules.length === 0 &&
    legacyRoleRewards &&
    typeof legacyRoleRewards === 'object'
  ) {
    for (const [levelKey, value] of Object.entries(legacyRoleRewards)) {
      const level = Number(levelKey);

      if (typeof value === 'string') {
        pushRule({
          level,
          roleId: value,
          stackable: true,
          removePrevious: false,
        });
      } else if (Array.isArray(value)) {
        for (const roleId of value) {
          pushRule({
            level,
            roleId,
            stackable: true,
            removePrevious: false,
          });
        }
      }
    }
  }

  rules.sort(
    (a, b) =>
      a.level - b.level ||
      a.roleId.localeCompare(b.roleId)
  );

  return rules;
}

export function getXpForLevel(level, curveConfig = null) {
  if (
    !Number.isInteger(level) ||
    level < 0 ||
    level > MAX_LEVEL
  ) {
    throw new TitanBotError(
      `Invalid level: ${level}. Must be between ${MIN_LEVEL} and ${MAX_LEVEL}`,
      ErrorTypes.VALIDATION,
      'The level must be a valid number.'
    );
  }

  if (curveConfig && typeof curveConfig === 'object') {
    return getCurveXpForLevel(level, curveConfig);
  }

  return Math.round(BASE_XP * Math.pow(level + 1, 1.5));
}

export function getLevelFromXp(xp, curveConfig = null) {
  if (!Number.isInteger(xp) || xp < 0) {
    throw new TitanBotError(
      `Invalid XP: ${xp}`,
      ErrorTypes.VALIDATION,
      'XP must be a non-negative number.'
    );
  }

  let level = 0;
  let xpNeeded = 0;

  while (
    xp >= getXpForLevel(level, curveConfig) &&
    level < MAX_LEVEL
  ) {
    xpNeeded = getXpForLevel(level, curveConfig);
    xp -= xpNeeded;
    level++;
  }

  return {
    level: Math.min(level, MAX_LEVEL),
    currentXp: xp,
    xpNeeded: getXpForLevel(
      Math.min(level, MAX_LEVEL),
      curveConfig
    ),
  };
}

export function calculateTotalXp(
  level,
  currentXp = 0,
  curveConfig = null
) {
  let total = currentXp;

  for (let i = 0; i < level; i++) {
    total += getXpForLevel(i, curveConfig);
  }

  return total;
}

/**
 * XP the member needs to earn at their CURRENT level to reach the next one.
 * This mirrors the loop in xpSystem.addXp.
 */
export function getXpToNextLevel(level, curveConfig = null) {
  const lvl = Math.max(
    0,
    Math.min(
      Math.floor(Number(level) || 0),
      MAX_LEVEL
    )
  );

  return Math.max(1, getXpForLevel(lvl, curveConfig));
}

// Keeps the leaderboard cache in sync with every save/delete.
const levelDataListeners = new Set();

export function onLevelDataChanged(listener) {
  levelDataListeners.add(listener);
  return () => levelDataListeners.delete(listener);
}

function notifyLevelDataChanged(guildId, userId, data) {
  for (const listener of levelDataListeners) {
    try {
      listener(String(guildId), String(userId), data);
    } catch (error) {
      logger.debug(
        'Level data listener failed:',
        error?.message || error
      );
    }
  }
}

function unwrapStored(data) {
  if (
    data &&
    typeof data === 'object' &&
    data.ok !== undefined &&
    data.value !== undefined
  ) {
    return unwrapStored(data.value);
  }

  return data;
}

/**
 * Reads every member's level record for a guild.
 */
export async function getAllLevelRows(client, guildId) {
  if (!guildId) return [];

  const prefix = getUserLevelPrefix(String(guildId));

  let keys = await client.db.list(prefix);

  if (!Array.isArray(keys)) {
    keys =
      keys && typeof keys === 'object'
        ? Object.keys(keys)
        : [];
  }

  keys = keys.filter(
    (key) =>
      typeof key === 'string' &&
      key.startsWith(prefix)
  );

  const rows = [];
  const CHUNK = 25;

  for (let i = 0; i < keys.length; i += CHUNK) {
    const chunk = keys.slice(i, i + CHUNK);

    const results = await Promise.all(
      chunk.map(async (key) => {
        try {
          const raw = unwrapStored(
            await client.db.get(key)
          );

          if (!raw || typeof raw !== 'object') {
            return null;
          }

          return {
            userId: key.slice(prefix.length),
            level: Math.max(
              0,
              Math.min(Number(raw.level) || 0, MAX_LEVEL)
            ),
            xp: Math.max(0, Number(raw.xp) || 0),
            totalXp: Math.max(
              0,
              Number(raw.totalXp) || 0
            ),
            weeklyXp: Math.max(
              0,
              Number(raw.weeklyXp) || 0
            ),
            monthlyXp: Math.max(
              0,
              Number(raw.monthlyXp) || 0
            ),
            lastMessage: Number(raw.lastMessage) || 0,
            rank: 0,
          };
        } catch (error) {
          logger.debug(
            `Skipping unreadable level record ${key}: ${error?.message || error}`
          );

          return null;
        }
      })
    );

    for (const row of results) {
      if (row) rows.push(row);
    }
  }

  // Activity leaderboards include members even if they have not earned XP.
  const activityStats = await getGuildActivityStats(client, String(guildId));
  const rowsByUser = new Map(rows.map((row) => [row.userId, row]));

  for (const [userId, stats] of activityStats) {
    const existing = rowsByUser.get(userId) || {
      userId, level: 0, xp: 0, totalXp: 0, weeklyXp: 0, monthlyXp: 0,
      lastMessage: 0, rank: 0,
    };
    existing.reactionCount = stats.reactionCount;
    existing.voiceTimeSeconds = stats.voiceTimeSeconds;
    rowsByUser.set(userId, existing);
  }

  for (const row of rowsByUser.values()) {
    row.reactionCount ??= 0;
    row.voiceTimeSeconds ??= 0;
  }

  return [...rowsByUser.values()];
}

export async function getGuildLevelEntries(client, guildId) {
  if (!guildId || typeof guildId !== 'string') {
    throw new TitanBotError(
      'Invalid guild ID',
      ErrorTypes.VALIDATION,
      'Guild ID is required.'
    );
  }

  const rows = await getAllLevelRows(client, guildId);

  return rows.filter(
    (data) =>
      data.totalXp > 0 ||
      data.level > 0 ||
      data.weeklyXp > 0 ||
      data.monthlyXp > 0 ||
      data.reactionCount > 0 ||
      data.voiceTimeSeconds > 0
  );
}

export async function getLeaderboard(
  client,
  guildId,
  limit = 10
) {
  try {
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      limit = Math.min(Math.max(limit, 1), 100);
    }

    const leaderboard = await getGuildLevelEntries(
      client,
      guildId
    );

    leaderboard.sort(
      (a, b) => b.totalXp - a.totalXp
    );

    leaderboard.forEach((entry, index) => {
      entry.rank = index + 1;
    });

    return leaderboard.slice(0, limit);
  } catch (error) {
    logger.error('Error getting leaderboard:', error);

    if (error instanceof TitanBotError) throw error;

    throw new TitanBotError(
      `Failed to fetch leaderboard: ${error.message}`,
      ErrorTypes.DATABASE,
      'Could not fetch the leaderboard at this time.'
    );
  }
}

export async function resetPeriodXp(
  client,
  guildId,
  period = 'weekly'
) {
  const field =
    period === 'monthly'
      ? 'monthlyXp'
      : 'weeklyXp';

  const entries = (
    await getGuildLevelEntries(client, guildId)
  ).filter(
    (entry) => (Number(entry[field]) || 0) > 0
  );

  let updatedCount = 0;
  const BATCH = 10;

  for (let i = 0; i < entries.length; i += BATCH) {
    const results = await Promise.all(
      entries.slice(i, i + BATCH).map((entry) =>
        Mutex.runExclusive(
          `leveling:${guildId}:${entry.userId}`,
          async () => {
            let changed = 0;

            await mutateUserLevelData(
              client,
              guildId,
              entry.userId,
              (fresh) => {
                if ((Number(fresh[field]) || 0) > 0) {
                  fresh[field] = 0;
                  changed = 1;
                }

                return fresh;
              }
            );

            return changed;
          }
        ).catch((error) => {
          logger.warn(
            `Could not reset ${field} for ${entry.userId} in guild ${guildId}:`,
            error?.message || error
          );

          return 0;
        })
      )
    );

    updatedCount += results.reduce(
      (total, value) => total + value,
      0
    );
  }

  logger.info(
    `Reset ${field} for ${updatedCount} member(s) in guild ${guildId}`
  );

  return updatedCount;
}

// ---------------------------------------------------------------------------
// Remembers which weekly/monthly resets already happened.
// Stored under a temp key because leveling keys are reserved for user records.
// ---------------------------------------------------------------------------

const periodResetStateKey = (guildId) =>
  `temp:leveling-period-resets:${guildId}`;

export async function getPeriodResetState(client, guildId) {
  try {
    const value = await client.db.get(
      periodResetStateKey(guildId)
    );

    return value && typeof value === 'object'
      ? value
      : {};
  } catch (error) {
    logger.warn(
      `Could not read period reset state for guild ${guildId}:`,
      error?.message || error
    );

    return {};
  }
}

export async function setPeriodResetState(
  client,
  guildId,
  state
) {
  try {
    await client.db.set(
      periodResetStateKey(guildId),
      state
    );
  } catch (error) {
    logger.warn(
      `Could not save period reset state for guild ${guildId}:`,
      error?.message || error
    );
  }
}

export function createLeaderboardEmbed(leaderboard, guild) {
  const embed = new EmbedBuilder()
    .setTitle(`✦ ${guild.name} Lounge Leaderboard`)
    .setColor(ROYAL_COLOR)
    .setTimestamp();

  if (!leaderboard || leaderboard.length === 0) {
    embed.setDescription(
      'No members have earned XP in the lounge yet!'
    );

    return embed;
  }

  const top3 = leaderboard.slice(0, 3);
  const rest = leaderboard.slice(3);

  const top3Text = top3
    .map((user, index) => {
      const medal = ['🥇', '🥈', '🥉'][index];

      return `${medal} **#${user.rank}** ${user.username} • Level ${user.level} (${user.totalXp.toLocaleString()} XP)`;
    })
    .join('\n');

  const restText = rest
    .map((user) => {
      return `**#${user.rank}** ${user.username} • Level ${user.level} (${user.totalXp.toLocaleString()} XP)`;
    })
    .join('\n');

  embed.setDescription(
    `**Top Lounge Members**\n${top3Text}${restText ? '\n\n' + restText : ''}`
  );

  return embed;
}

export async function getLevelingConfig(client, guildId) {
  const defaults = {
    enabled: true,
    xpPerMessage: { min: 30, max: 150 },
    xpCooldown: 20,
    levelUpMessage:
      '{user} has ascended from level **{oldLevel}** to level **{level}**!',
    levelUpChannel: null,
    highlightChannel: null,
    ignoredChannels: [],
    ignoredRoles: [],
    blacklistedUsers: [],
    roleRewards: {},
    roleRewardRules: [],
    curveConfig: normalizeCurveConfig({
      curve: XP_CURVES.EXPONENTIAL,
      baseXp: BASE_XP,
      multiplier: 1.5,
      linearStep: 150,
      maxLevel: null,
    }),
    announceLevelUp: true,
    xpMultiplier: 1,
  };

  try {
    const guildConfig = await getGuildConfig(
      client,
      guildId
    );

    const saved = guildConfig?.leveling || {};

    const curveConfig = normalizeCurveConfig({
      ...defaults.curveConfig,
      ...(saved.curveConfig || {}),
    });

    const roleRewardRules = normalizeRoleRewardRules(
      saved.roleRewardRules,
      saved.roleRewards
    );

    return {
      ...defaults,
      ...saved,
      xpPerMessage: {
        min:
          saved.xpPerMessage?.min ??
          saved.xpRange?.min ??
          defaults.xpPerMessage.min,
        max:
          saved.xpPerMessage?.max ??
          saved.xpRange?.max ??
          defaults.xpPerMessage.max,
      },
      curveConfig,
      roleRewardRules,
    };
  } catch (error) {
    logger.error(
      `Error getting leveling config for guild ${guildId}:`,
      error
    );

    return defaults;
  }
}

export async function getUserLevelData(
  client,
  guildId,
  userId
) {
  try {
    if (!guildId || !userId) {
      throw new TitanBotError(
        'Guild ID and User ID are required',
        ErrorTypes.VALIDATION
      );
    }

    const key = getUserLevelKey(guildId, userId);
    const data = await client.db.get(key);

    if (!data) {
      return {
        xp: 0,
        level: 0,
        totalXp: 0,
        weeklyXp: 0,
        monthlyXp: 0,
        lastMessage: 0,
        rank: 0,
      };
    }

    return {
      xp: Math.max(0, Number(data.xp) || 0),
      level: Math.max(
        0,
        Math.min(Number(data.level) || 0, MAX_LEVEL)
      ),
      totalXp: Math.max(
        0,
        Number(data.totalXp) || 0
      ),
      weeklyXp: Math.max(
        0,
        Number(data.weeklyXp) || 0
      ),
      monthlyXp: Math.max(
        0,
        Number(data.monthlyXp) || 0
      ),
      lastMessage: Number(data.lastMessage) || 0,
      rank: Number(data.rank) || 0,
    };
  } catch (error) {
    logger.error(
      `Error getting user level data for ${userId}:`,
      error
    );

    if (error instanceof TitanBotError) throw error;

    throw new TitanBotError(
      `Failed to fetch user data: ${error.message}`,
      ErrorTypes.DATABASE,
      'Could not fetch level data at this time.'
    );
  }
}

/**
 * Atomically mutate one member's level record through the database wrapper.
 * PostgreSQL uses SELECT FOR UPDATE; memory storage serializes updates.
 */
export async function mutateUserLevelData(
  client,
  guildId,
  userId,
  mutator
) {
  try {
    if (
      !guildId ||
      !userId ||
      typeof mutator !== 'function'
    ) {
      throw new TitanBotError(
        'Guild ID, User ID, and updater are required',
        ErrorTypes.VALIDATION
      );
    }

    if (
      typeof client?.db?.mutateUserLevelData === 'function'
    ) {
      const updated = await client.db.mutateUserLevelData(
        guildId,
        userId,
        async (current) => {
          const normalized = {
            xp: Math.max(0, Number(current?.xp) || 0),
            level: Math.max(
              0,
              Math.min(
                Number(current?.level) || 0,
                MAX_LEVEL
              )
            ),
            totalXp: Math.max(
              0,
              Number(current?.totalXp) || 0
            ),
            weeklyXp: Math.max(
              0,
              Number(current?.weeklyXp) || 0
            ),
            monthlyXp: Math.max(
              0,
              Number(current?.monthlyXp) || 0
            ),
            lastMessage: Number(current?.lastMessage) || 0,
            rank: Math.max(
              0,
              Number(current?.rank) || 0
            ),
          };

          return mutator(normalized);
        }
      );

      notifyLevelDataChanged(
        guildId,
        userId,
        updated
      );

      return updated;
    }

    const current = await getUserLevelData(
      client,
      guildId,
      userId
    );

    const updated = await mutator({ ...current });

    await saveUserLevelData(
      client,
      guildId,
      userId,
      updated
    );

    return updated;
  } catch (error) {
    logger.error(
      `Error mutating user level data for ${userId}:`,
      error
    );

    if (error instanceof TitanBotError) throw error;

    throw new TitanBotError(
      `Failed to mutate level data: ${error.message}`,
      ErrorTypes.DATABASE,
      'Could not update level data at this time.'
    );
  }
}

export async function saveUserLevelData(
  client,
  guildId,
  userId,
  data
) {
  try {
    if (!guildId || !userId) {
      throw new TitanBotError(
        'Guild ID and User ID are required',
        ErrorTypes.VALIDATION
      );
    }

    if (!data || typeof data !== 'object') {
      throw new TitanBotError(
        'Invalid user level data',
        ErrorTypes.VALIDATION
      );
    }

    const sanitizedData = {
      xp: Math.max(0, Number(data.xp) || 0),
      level: Math.max(
        0,
        Math.min(Number(data.level) || 0, MAX_LEVEL)
      ),
      totalXp: Math.max(
        0,
        Number(data.totalXp) || 0
      ),
      weeklyXp: Math.max(
        0,
        Number(data.weeklyXp) || 0
      ),
      monthlyXp: Math.max(
        0,
        Number(data.monthlyXp) || 0
      ),
      lastMessage: Number(data.lastMessage) || 0,
      rank: Number(data.rank) || 0,
    };

    const key = getUserLevelKey(guildId, userId);

    await client.db.set(key, sanitizedData);

    notifyLevelDataChanged(
      guildId,
      userId,
      sanitizedData
    );
  } catch (error) {
    logger.error(
      `Error saving user level data for ${userId}:`,
      error
    );

    if (error instanceof TitanBotError) throw error;

    throw new TitanBotError(
      `Failed to save user data: ${error.message}`,
      ErrorTypes.DATABASE,
      'Could not save level data at this time.'
    );
  }
}

export async function saveLevelingConfig(
  client,
  guildId,
  config
) {
  try {
    if (!guildId || !config) {
      throw new TitanBotError(
        'Guild ID and config are required',
        ErrorTypes.VALIDATION
      );
    }

    const guildConfig = await getGuildConfig(
      client,
      guildId
    );

    if (
      config.xpCooldown &&
      (config.xpCooldown < 0 || config.xpCooldown > 3600)
    ) {
      throw new TitanBotError(
        'XP cooldown must be between 0 and 3600 seconds',
        ErrorTypes.VALIDATION,
        'Cooldown must be between 0 and 3600 seconds.'
      );
    }

    if (
      config.xpRange &&
      (
        config.xpRange.min < 1 ||
        config.xpRange.max < 1 ||
        config.xpRange.min > config.xpRange.max
      )
    ) {
      throw new TitanBotError(
        'Invalid XP range configuration',
        ErrorTypes.VALIDATION,
        'Minimum XP must be less than maximum XP, and both must be positive.'
      );
    }

    const existingLeveling = guildConfig?.leveling || {};

    const mergedLeveling = {
      ...existingLeveling,
      ...config,
    };

    mergedLeveling.curveConfig = normalizeCurveConfig({
      curve: XP_CURVES.EXPONENTIAL,
      baseXp: BASE_XP,
      multiplier: 1.5,
      linearStep: 150,
      maxLevel: null,
      ...(existingLeveling.curveConfig || {}),
      ...(config.curveConfig || {}),
    });

    mergedLeveling.roleRewardRules =
      normalizeRoleRewardRules(
        config.roleRewardRules ??
          existingLeveling.roleRewardRules,
        config.roleRewards ??
          existingLeveling.roleRewards
      );

    guildConfig.leveling = mergedLeveling;

    await setGuildConfig(
      client,
      guildId,
      guildConfig
    );

    logger.info(
      `Leveling config updated for guild ${guildId}`
    );
  } catch (error) {
    logger.error(
      `Error saving leveling config for guild ${guildId}:`,
      error
    );

    if (error instanceof TitanBotError) throw error;

    throw new TitanBotError(
      `Failed to save config: ${error.message}`,
      ErrorTypes.DATABASE,
      'Could not save configuration at this time.'
    );
  }
}

export async function addLevels(
  client,
  guildId,
  userId,
  levels
) {
  try {
    const levelingConfig = await getLevelingConfig(
      client,
      guildId
    );

    if (!levelingConfig?.enabled) {
      throw new TitanBotError(
        'Leveling system is disabled on this server',
        ErrorTypes.CONFIGURATION,
        'The leveling system is currently disabled on this server.'
      );
    }

    if (!Number.isInteger(levels) || levels <= 0) {
      throw new TitanBotError(
        `Invalid level amount: ${levels}`,
        ErrorTypes.VALIDATION,
        'You must add a positive number of levels.'
      );
    }

    const userData = await getUserLevelData(
      client,
      guildId,
      userId
    );

    const oldLevel = userData.level;
    const newLevel = oldLevel + levels;

    if (newLevel > MAX_LEVEL) {
      throw new TitanBotError(
        `Level ${newLevel} exceeds maximum level ${MAX_LEVEL}`,
        ErrorTypes.VALIDATION,
        `Maximum level is ${MAX_LEVEL}.`
      );
    }

    const newXp = 0;

    const newTotalXp = calculateTotalXp(
      newLevel,
      newXp,
      levelingConfig.curveConfig
    );

    userData.level = newLevel;
    userData.xp = newXp;
    userData.totalXp = newTotalXp;

    await saveUserLevelData(
      client,
      guildId,
      userId,
      userData
    );

    logger.info(
      `Added ${levels} levels (${oldLevel} -> ${newLevel}) to user ${userId} in guild ${guildId}`
    );

    return {
      ...userData,
      oldLevel,
      newLevel,
    };
  } catch (error) {
    logger.error(
      `Error adding levels for user ${userId}:`,
      error
    );

    if (error instanceof TitanBotError) throw error;

    throw new TitanBotError(
      `Failed to add levels: ${error.message}`,
      ErrorTypes.DATABASE,
      'Could not add levels at this time.'
    );
  }
}

export async function removeLevels(
  client,
  guildId,
  userId,
  levels
) {
  try {
    const levelingConfig = await getLevelingConfig(
      client,
      guildId
    );

    if (!levelingConfig?.enabled) {
      throw new TitanBotError(
        'Leveling system is disabled on this server',
        ErrorTypes.CONFIGURATION,
        'The leveling system is currently disabled on this server.'
      );
    }

    if (!Number.isInteger(levels) || levels <= 0) {
      throw new TitanBotError(
        `Invalid level amount: ${levels}`,
        ErrorTypes.VALIDATION,
        'You must remove a positive number of levels.'
      );
    }

    const userData = await getUserLevelData(
      client,
      guildId,
      userId
    );

    const newLevel = Math.max(
      MIN_LEVEL,
      userData.level - levels
    );

    const newXp = 0;

    const newTotalXp = calculateTotalXp(
      newLevel,
      newXp,
      levelingConfig.curveConfig
    );

    userData.level = newLevel;
    userData.xp = newXp;
    userData.totalXp = newTotalXp;

    await saveUserLevelData(
      client,
      guildId,
      userId,
      userData
    );

    logger.info(
      `Removed ${levels} levels from user ${userId} in guild ${guildId}`
    );

    return userData;
  } catch (error) {
    logger.error(
      `Error removing levels for user ${userId}:`,
      error
    );

    if (error instanceof TitanBotError) throw error;

    throw new TitanBotError(
      `Failed to remove levels: ${error.message}`,
      ErrorTypes.DATABASE,
      'Could not remove levels at this time.'
    );
  }
}

export async function setUserLevel(
  client,
  guildId,
  userId,
  level
) {
  try {
    const levelingConfig = await getLevelingConfig(
      client,
      guildId
    );

    if (!levelingConfig?.enabled) {
      throw new TitanBotError(
        'Leveling system is disabled on this server',
        ErrorTypes.CONFIGURATION,
        'The leveling system is currently disabled on this server.'
      );
    }

    if (
      !Number.isInteger(level) ||
      level < MIN_LEVEL ||
      level > MAX_LEVEL
    ) {
      throw new TitanBotError(
        `Invalid level: ${level}`,
        ErrorTypes.VALIDATION,
        `Level must be between ${MIN_LEVEL} and ${MAX_LEVEL}.`
      );
    }

    const userData = await getUserLevelData(
      client,
      guildId,
      userId
    );

    const newXp = 0;

    const newTotalXp = calculateTotalXp(
      level,
      newXp,
      levelingConfig.curveConfig
    );

    userData.level = level;
    userData.xp = newXp;
    userData.totalXp = newTotalXp;

    await saveUserLevelData(
      client,
      guildId,
      userId,
      userData
    );

    logger.info(
      `Set level for user ${userId} to ${level} in guild ${guildId}`
    );

    return userData;
  } catch (error) {
    logger.error(
      `Error setting level for user ${userId}:`,
      error
    );

    if (error instanceof TitanBotError) throw error;

    throw new TitanBotError(
      `Failed to set level: ${error.message}`,
      ErrorTypes.DATABASE,
      'Could not set level at this time.'
    );
  }
}

export async function deleteUserLevelData(
  client,
  guildId,
  userId
) {
  try {
    if (!guildId || !userId) {
      throw new TitanBotError(
        'Guild ID and User ID are required',
        ErrorTypes.VALIDATION
      );
    }

    const key = getUserLevelKey(guildId, userId);

    await client.db.delete(key);

    notifyLevelDataChanged(
      guildId,
      userId,
      null
    );

    logger.debug(
      `Deleted level data for user ${userId} in guild ${guildId}`
    );
  } catch (error) {
    logger.error(
      `Error deleting level data for user ${userId}:`,
      error
    );

    if (error instanceof TitanBotError) throw error;

    logger.warn(
      `Could not delete level data for user ${userId} in guild ${guildId}`
    );
  }
}
