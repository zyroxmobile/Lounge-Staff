import { logger } from '../../utils/logger.js';
import { getGuildActivityStats } from './activityStats.js';

const MAX_LEVEL = 1000;

/**
 * Loads leaderboard rows efficiently.
 * PostgreSQL uses one set-based query instead of listing every key and then
 * issuing one SELECT per member. Memory storage keeps the compatibility path.
 */
export async function getLeaderboardRows(client, guildId) {
  if (!guildId) return [];

  const normalizedGuildId = String(guildId);
  const wrapper = client?.db;
  const postgres = wrapper?.db;
  const usePostgres =
    wrapper?.useFallback !== true &&
    postgres?.pool &&
    typeof postgres.isAvailable === 'function' &&
    postgres.isAvailable();

  let rows = [];

  if (usePostgres) {
    const result = await postgres.pool.query(
      `SELECT user_id, xp, level, total_xp, weekly_xp, monthly_xp,
              last_message, rank
       FROM user_levels
       WHERE guild_id = $1`,
      [normalizedGuildId]
    );

    rows = result.rows.map((raw) => ({
      userId: String(raw.user_id),
      level: Math.max(0, Math.min(Number(raw.level) || 0, MAX_LEVEL)),
      xp: Math.max(0, Number(raw.xp) || 0),
      totalXp: Math.max(0, Number(raw.total_xp) || 0),
      weeklyXp: Math.max(0, Number(raw.weekly_xp) || 0),
      monthlyXp: Math.max(0, Number(raw.monthly_xp) || 0),
      lastMessage: raw.last_message instanceof Date
        ? raw.last_message.getTime()
        : (Date.parse(raw.last_message) || Number(raw.last_message) || 0),
      rank: Number(raw.rank) || 0,
    }));
  } else {
    // Fallback storage has no SQL bulk-read capability.
    const prefix = `guild:${normalizedGuildId}:leveling:users:`;
    let keys = await client.db.list(prefix);

    if (!Array.isArray(keys)) {
      keys = keys && typeof keys === 'object' ? Object.keys(keys) : [];
    }

    const validKeys = keys.filter(
      (key) => typeof key === 'string' && key.startsWith(prefix)
    );

    const CHUNK_SIZE = 25;

    for (let offset = 0; offset < validKeys.length; offset += CHUNK_SIZE) {
      const chunk = validKeys.slice(offset, offset + CHUNK_SIZE);

      const batch = await Promise.all(chunk.map(async (key) => {
        try {
          let raw = await client.db.get(key);

          while (
            raw &&
            typeof raw === 'object' &&
            raw.ok !== undefined &&
            raw.value !== undefined
          ) {
            raw = raw.value;
          }

          if (!raw || typeof raw !== 'object') return null;

          return {
            userId: key.slice(prefix.length),
            level: Math.max(0, Math.min(Number(raw.level) || 0, MAX_LEVEL)),
            xp: Math.max(0, Number(raw.xp) || 0),
            totalXp: Math.max(0, Number(raw.totalXp) || 0),
            weeklyXp: Math.max(0, Number(raw.weeklyXp) || 0),
            monthlyXp: Math.max(0, Number(raw.monthlyXp) || 0),
            lastMessage: Number(raw.lastMessage) || 0,
            rank: 0,
          };
        } catch (error) {
          logger.warn(
            `Could not read leaderboard record ${key}: ${error?.message || error}`
          );

          return null;
        }
      }));

      rows.push(...batch.filter(Boolean));
    }
  }

  const activityStats = await getGuildActivityStats(
    client,
    normalizedGuildId
  );

  const rowsByUser = new Map(
    rows.map((row) => [row.userId, row])
  );

  for (const [userId, stats] of activityStats) {
    const row = rowsByUser.get(userId) || {
      userId,
      level: 0,
      xp: 0,
      totalXp: 0,
      weeklyXp: 0,
      monthlyXp: 0,
      lastMessage: 0,
      rank: 0,
    };

    row.reactionCount = stats.reactionCount;
    row.voiceTimeSeconds = stats.voiceTimeSeconds;

    rowsByUser.set(userId, row);
  }

  for (const row of rowsByUser.values()) {
    row.reactionCount ??= 0;
    row.voiceTimeSeconds ??= 0;
  }

  return [...rowsByUser.values()];
}
