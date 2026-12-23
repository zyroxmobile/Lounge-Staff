import { getAllLevelRows, onLevelDataChanged } from './leveling.js';
import { logger } from '../../utils/logger.js';
import { onActivityStatsChanged } from './activityStats.js';

/**
 * In-memory leaderboard cache.
 *
 * - Rows come straight from the database (no Discord member fetch, no 100/500-row cap).
 * - Every save/delete of a member's level data (XP gained, /xpadd, /xpremove, the weekly/monthly
 *   reset, ...) patches the cache instantly, so it is always live without re-reading the database.
 * - A background refresh (stale-while-revalidate) is only a safety net; callers never wait for it
 *   after the first load.
 * - Rendered leaderboard page images are cached too, so flipping between pages is instant.
 */

export const LEADERBOARD_MODES = ['total', 'weekly', 'monthly', 'reactions', 'voice'];

const REFRESH_AFTER_MS = 5 * 60 * 1000;
const PAGE_CARD_TTL_MS = 10 * 60 * 1000;
const MAX_PAGE_CARDS = 120;

const guilds = new Map(); // guildId -> state

function getState(guildId) {
  const id = String(guildId);
  let state = guilds.get(id);
  if (!state) {
    state = {
      rows: new Map(), // userId -> row
      loadedAt: 0,
      version: 0,
      sorted: new Map(), // mode -> ranked entries
      refreshing: null,
      patched: new Set(),
    };
    guilds.set(id, state);
  }
  return state;
}

function bump(state) {
  state.version += 1;
  state.sorted.clear();
}

async function refresh(client, guildId) {
  const state = getState(guildId);
  if (state.refreshing) return state.refreshing;

  state.patched = new Set();
  state.refreshing = (async () => {
    try {
      const fresh = await getAllLevelRows(client, String(guildId));
      const next = new Map();
      for (const row of fresh) next.set(row.userId, row);
      // Anything saved while we were reading is newer than what we just read.
      for (const userId of state.patched) {
        const live = state.rows.get(userId);
        if (live) next.set(userId, live);
        else next.delete(userId);
      }
      state.rows = next;
      state.loadedAt = Date.now();
      bump(state);
    } catch (err) {
      logger.warn(`Leaderboard cache refresh failed for guild ${guildId}:`, err?.message || err);
    } finally {
      state.refreshing = null;
      state.patched = new Set();
    }
  })();

  return state.refreshing;
}

async function ensureLoaded(client, guildId) {
  const state = getState(guildId);
  if (!state.loadedAt) {
    await refresh(client, guildId); // first load: must wait
  } else if (Date.now() - state.loadedAt > REFRESH_AFTER_MS) {
    refresh(client, guildId); // stale: serve what we have, refresh in the background
  }
  return state;
}

function compare(mode) {
  if (mode === 'weekly') {
    return (a, b) => b.weeklyXp - a.weeklyXp || b.totalXp - a.totalXp || (a.userId < b.userId ? -1 : 1);
  }
  if (mode === 'monthly') {
    return (a, b) => b.monthlyXp - a.monthlyXp || b.totalXp - a.totalXp || (a.userId < b.userId ? -1 : 1);
  }
  if (mode === 'reactions') {
    return (a, b) => b.reactionCount - a.reactionCount || (a.userId < b.userId ? -1 : 1);
  }
  if (mode === 'voice') {
    return (a, b) => b.voiceTimeSeconds - a.voiceTimeSeconds || (a.userId < b.userId ? -1 : 1);
  }
  return (a, b) => b.totalXp - a.totalXp || b.level - a.level || (a.userId < b.userId ? -1 : 1);
}

/**
 * Ranked entries for one view. Weekly / monthly views only contain members who earned XP in that period.
 * Returns { entries, version }; every entry has { rank, userId, level, xp, totalXp, weeklyXp, monthlyXp, value }.
 */
export async function getLeaderboardView(client, guildId, mode = 'total') {
  const safeMode = LEADERBOARD_MODES.includes(mode) ? mode : 'total';
  const state = await ensureLoaded(client, guildId);

  let entries = state.sorted.get(safeMode);
  if (!entries) {
    entries = [...state.rows.values()].map((row) => ({ ...row }));

    if (safeMode === 'weekly') entries = entries.filter((e) => e.weeklyXp > 0);
    else if (safeMode === 'monthly') entries = entries.filter((e) => e.monthlyXp > 0);
    else if (safeMode === 'reactions') entries = entries.filter((e) => e.reactionCount > 0);
    else if (safeMode === 'voice') entries = entries.filter((e) => e.voiceTimeSeconds > 0);
    else entries = entries.filter((e) => e.totalXp > 0 || e.level > 0);

    entries.sort(compare(safeMode));
    entries.forEach((entry, i) => {
      entry.rank = i + 1;
      entry.value =
        safeMode === 'weekly' ? entry.weeklyXp
          : safeMode === 'monthly' ? entry.monthlyXp
          : safeMode === 'reactions' ? entry.reactionCount
          : safeMode === 'voice' ? entry.voiceTimeSeconds
          : entry.totalXp;
    });
    state.sorted.set(safeMode, entries);
  }

  return { entries, version: state.version };
}

/**
 * Overall rank (by total XP) of a member. ALWAYS a positive number: members with no XP yet are
 * ranked just below everyone who has some. Returns 0 only if the leaderboard could not be read at all.
 */
export async function getCachedUserRank(client, guildId, userId) {
  try {
    const { entries } = await getLeaderboardView(client, guildId, 'total');
    const found = entries.find((e) => e.userId === String(userId));
    return found ? found.rank : entries.length + 1;
  } catch (err) {
    logger.warn(`Could not compute rank for ${userId} in ${guildId}:`, err?.message || err);
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Rendered page cache
// ---------------------------------------------------------------------------

const pageCardCache = new Map(); // key -> { value, ts }

export function getCachedPageCard(cacheKey) {
  const hit = pageCardCache.get(cacheKey);
  if (!hit) return null;
  if (Date.now() - hit.ts > PAGE_CARD_TTL_MS) {
    pageCardCache.delete(cacheKey);
    return null;
  }
  return hit.value;
}

export function setCachedPageCard(cacheKey, value) {
  if (pageCardCache.size >= MAX_PAGE_CARDS) {
    const oldestKey = pageCardCache.keys().next().value;
    if (oldestKey) pageCardCache.delete(oldestKey);
  }
  pageCardCache.set(cacheKey, { value, ts: Date.now() });
}

export function invalidateGuildPageCards(guildId) {
  const prefix = `${guildId}:`;
  for (const key of pageCardCache.keys()) {
    if (key.startsWith(prefix)) pageCardCache.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Keeping the cache live
// ---------------------------------------------------------------------------

/** Force a reload from the database (waits for it). */
export async function refreshGuildLeaderboardCache(client, guildId) {
  await refresh(client, guildId);
}

export async function warmAllGuildLeaderboardCaches(client) {
  if (!client?.guilds?.cache) return;
  const guildIds = [...client.guilds.cache.keys()];
  for (const guildId of guildIds) {
    await refresh(client, guildId).catch(() => {});
  }
  logger.info(`Warmed leaderboard cache for ${guildIds.length} guild(s)`);
}

// Every saveUserLevelData / deleteUserLevelData call lands here.
onLevelDataChanged((guildId, userId, data) => {
  const state = guilds.get(guildId);
  if (!state || !state.loadedAt) return; // nothing cached yet, the first load will read fresh data

  if (data === null) {
    state.rows.delete(userId);
  } else {
    const previous = state.rows.get(userId);
    state.rows.set(userId, {
      userId,
      level: data.level,
      xp: data.xp,
      totalXp: data.totalXp,
      weeklyXp: data.weeklyXp,
      monthlyXp: data.monthlyXp,
      reactionCount: data.reactionCount ?? previous?.reactionCount ?? 0,
      voiceTimeSeconds: data.voiceTimeSeconds ?? previous?.voiceTimeSeconds ?? 0,
      lastMessage: data.lastMessage,
      rank: 0,
    });
  }

  if (state.refreshing) state.patched.add(userId);
  bump(state);
});


// Activity counters are independent of XP awards, but update the same cache.
onActivityStatsChanged((guildId, userId, stats) => {
  const state = guilds.get(guildId);
  if (!state || !state.loadedAt) return;
  const row = state.rows.get(userId) || {
    userId, level: 0, xp: 0, totalXp: 0, weeklyXp: 0, monthlyXp: 0,
    lastMessage: 0, rank: 0, reactionCount: 0, voiceTimeSeconds: 0,
  };
  row.reactionCount = stats.reactionCount;
  row.voiceTimeSeconds = stats.voiceTimeSeconds;
  state.rows.set(userId, row);
  if (state.refreshing) state.patched.add(userId);
  bump(state);
});
