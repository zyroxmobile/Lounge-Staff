import { logger } from '../../utils/logger.js';

const TABLE = 'leveling_activity_stats';
const KV_PREFIX = 'leveling:activity:';
const listeners = new Set();

function getPool(client) {
  const wrapper = client?.db;
  const database = wrapper?.db;
  if (
    wrapper?.useFallback !== true &&
    database?.pool &&
    typeof database.isAvailable === 'function' &&
    database.isAvailable()
  ) {
    return database.pool;
  }
  return null;
}

function normalizeStats(row = {}) {
  return {
    reactionCount: Math.max(0, Number(row.reactionCount ?? row.reaction_count) || 0),
    voiceTimeSeconds: Math.max(0, Number(row.voiceTimeSeconds ?? row.voice_time_seconds) || 0),
  };
}

function notify(guildId, userId, stats) {
  for (const listener of listeners) {
    try {
      listener(String(guildId), String(userId), stats);
    } catch (error) {
      logger.debug('[activityStats] Listener failed:', error?.message || error);
    }
  }
}

export function onActivityStatsChanged(listener) {
  if (typeof listener === 'function') listeners.add(listener);
  return () => listeners.delete(listener);
}

async function updateStat(client, guildId, userId, column, delta) {
  const amount = Math.trunc(Number(delta) || 0);
  if (!guildId || !userId || amount === 0) return null;

  const pool = getPool(client);
  let stats;

  if (pool) {
    const result = await pool.query(
      `INSERT INTO ${TABLE} (guild_id, user_id, ${column})
       VALUES ($1, $2, GREATEST(0, $3))
       ON CONFLICT (guild_id, user_id) DO UPDATE
       SET ${column} = GREATEST(0, ${TABLE}.${column} + $3), updated_at = CURRENT_TIMESTAMP
       RETURNING reaction_count, voice_time_seconds`,
      [String(guildId), String(userId), amount]
    );
    stats = normalizeStats(result.rows[0]);
  } else {
    const key = `${KV_PREFIX}${guildId}:${userId}`;
    const current = normalizeStats(await client.db.get(key, {}));
    if (column === 'reaction_count') current.reactionCount = Math.max(0, current.reactionCount + amount);
    else current.voiceTimeSeconds = Math.max(0, current.voiceTimeSeconds + amount);
    await client.db.set(key, current);
    stats = current;
  }

  notify(guildId, userId, stats);
  return stats;
}

export function recordReactionReceived(client, guildId, userId, delta = 1) {
  return updateStat(client, guildId, userId, 'reaction_count', delta);
}

export function recordVoiceTime(client, guildId, userId, seconds) {
  const safeSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!safeSeconds) return Promise.resolve(null);
  return updateStat(client, guildId, userId, 'voice_time_seconds', safeSeconds);
}

export async function getGuildActivityStats(client, guildId) {
  const pool = getPool(client);
  const result = new Map();

  if (pool) {
    const query = await pool.query(
      `SELECT user_id, reaction_count, voice_time_seconds
       FROM ${TABLE} WHERE guild_id = $1`,
      [String(guildId)]
    );
    for (const row of query.rows) result.set(String(row.user_id), normalizeStats(row));
    return result;
  }

  const prefix = `${KV_PREFIX}${guildId}:`;
  const listed = await client.db.list(prefix);
  const keys = Array.isArray(listed) ? listed : (listed && typeof listed === 'object' ? Object.keys(listed) : []);
  for (const key of keys) {
    const raw = await client.db.get(key, {});
    result.set(key.slice(prefix.length), normalizeStats(raw));
  }
  return result;
}
