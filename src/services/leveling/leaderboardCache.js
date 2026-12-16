import { getLeaderboard } from './leveling.js';
import { logger } from '../../utils/logger.js';

const guildRowsMap = new Map(); // guildId -> Array<entry>
const pageCardCache = new Map(); // cacheKey -> { payload, ts }
const PAGE_CARD_TTL_MS = 10 * 60 * 1000;
const MAX_PAGE_CARDS = 120;

export function getWeeklyXpValue(entry) {
  return Number(entry?.weeklyXp ?? entry?.weekXp ?? entry?.xpThisWeek ?? 0);
}

export function getMonthlyXpValue(entry) {
  return Number(entry?.monthlyXp ?? entry?.monthXp ?? entry?.xpThisMonth ?? 0);
}

export function getSortedLeaderboard(rows, mode = 'total') {
  const list = Array.isArray(rows) ? [...rows] : [];
  return list.sort((a, b) => {
    if (mode === 'weekly') {
      const diff = getWeeklyXpValue(b) - getWeeklyXpValue(a);
      if (diff !== 0) return diff;
      return Number(b?.totalXp ?? b?.xp ?? 0) - Number(a?.totalXp ?? a?.xp ?? 0);
    }
    if (mode === 'monthly') {
      const diff = getMonthlyXpValue(b) - getMonthlyXpValue(a);
      if (diff !== 0) return diff;
      return Number(b?.totalXp ?? b?.xp ?? 0) - Number(a?.totalXp ?? a?.xp ?? 0);
    }
    // Default: 'total' (Overall XP)
    const diff = Number(b?.totalXp ?? b?.xp ?? 0) - Number(a?.totalXp ?? a?.xp ?? 0);
    if (diff !== 0) return diff;
    return Number(b?.level ?? 0) - Number(a?.level ?? 0);
  });
}

export function invalidateGuildPageCards(guildId) {
  const prefix = `${guildId}:`;
  for (const key of pageCardCache.keys()) {
    if (key.startsWith(prefix)) {
      pageCardCache.delete(key);
    }
  }
}

export function getCachedPageCard(cacheKey) {
  const hit = pageCardCache.get(cacheKey);
  if (!hit) return null;
  if (Date.now() - hit.ts > PAGE_CARD_TTL_MS) {
    pageCardCache.delete(cacheKey);
    return null;
  }
  return hit.payload;
}

export function setCachedPageCard(cacheKey, payload) {
  if (pageCardCache.size >= MAX_PAGE_CARDS) {
    const oldestKey = pageCardCache.keys().next().value;
    if (oldestKey) pageCardCache.delete(oldestKey);
  }
  pageCardCache.set(cacheKey, { payload, ts: Date.now() });
}

export async function refreshGuildLeaderboardCache(client, guildId) {
  if (!guildId) return [];

  for (const args of [
    [client, guildId, 500],
    [client, guildId, 100],
    [client, guildId],
  ]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await getLeaderboard(...args);
        if (Array.isArray(res) && res.length > 0) {
          guildRowsMap.set(String(guildId), res);
          invalidateGuildPageCards(String(guildId));
          return res;
        }
      } catch (err) {
        logger.debug('Leaderboard cache refresh attempt failed:', err?.message || err);
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }

  return guildRowsMap.get(String(guildId)) || [];
}

export async function getLeaderboardRowsFromCache(client, guildId) {
  const id = String(guildId);
  const existing = guildRowsMap.get(id);
  if (Array.isArray(existing) && existing.length > 0) {
    return existing;
  }
  return refreshGuildLeaderboardCache(client, id);
}

/**
 * Call this whenever a user gains/loses XP or levels up so the cache stays live.
 */
export function updateUserXpInCache(guildId, userId, patch = {}) {
  const gId = String(guildId);
  const uId = String(userId);
  const rows = guildRowsMap.get(gId);
  if (!Array.isArray(rows) || rows.length === 0) return;

  const idx = rows.findIndex((r) => String(r.userId) === uId);
  const addedXp = Number(patch.addedXp ?? 0);

  if (idx !== -1) {
    const cur = rows[idx];
    rows[idx] = {
      ...cur,
      ...patch,
      xp: patch.xp !== undefined ? Number(patch.xp) : Number(cur.xp ?? 0) + addedXp,
      totalXp:
        patch.totalXp !== undefined
          ? Number(patch.totalXp)
          : Number(cur.totalXp ?? cur.xp ?? 0) + addedXp,
      weeklyXp:
        patch.weeklyXp !== undefined
          ? Number(patch.weeklyXp)
          : getWeeklyXpValue(cur) + Math.max(0, addedXp),
      monthlyXp:
        patch.monthlyXp !== undefined
          ? Number(patch.monthlyXp)
          : getMonthlyXpValue(cur) + Math.max(0, addedXp),
      level: patch.level !== undefined ? Number(patch.level) : Number(cur.level ?? 0),
    };
  } else if (patch.xp !== undefined || patch.totalXp !== undefined || patch.level !== undefined) {
    rows.push({
      userId: uId,
      level: Number(patch.level ?? 0),
      xp: Number(patch.xp ?? addedXp),
      totalXp: Number(patch.totalXp ?? patch.xp ?? addedXp),
      weeklyXp: Number(patch.weeklyXp ?? Math.max(0, addedXp)),
      monthlyXp: Number(patch.monthlyXp ?? Math.max(0, addedXp)),
    });
  }

  invalidateGuildPageCards(gId);
}

export async function getCachedUserRank(client, guildId, userId) {
  const rows = await getLeaderboardRowsFromCache(client, guildId);
  const sorted = getSortedLeaderboard(rows, 'total');
  const idx = sorted.findIndex((entry) => String(entry.userId) === String(userId));
  if (idx === -1) return 0;
  return idx + 1;
}

export async function warmAllGuildLeaderboardCaches(client) {
  if (!client?.guilds?.cache) return;
  const guildIds = [...client.guilds.cache.keys()];
  for (const guildId of guildIds) {
    await refreshGuildLeaderboardCache(client, guildId).catch(() => {});
  }
  logger.info(`Warmed leaderboard cache for ${guildIds.length} guild(s)`);
}
