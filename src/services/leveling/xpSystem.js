// xpSystem.js

import { EmbedBuilder } from 'discord.js';
import { logger } from '../../utils/logger.js';
import {
  getLevelingConfig,
  getXpForLevel,
  getUserLevelData,
  saveUserLevelData,
  getGuildLevelEntries,
  resetPeriodXp,
  getXpToNextLevel,
  getPeriodResetState,
  setPeriodResetState,
  normalizeRoleRewardRules,
} from './leveling.js';
import { computeAwardedXp } from './xpPipeline.js';
import { syncLevelRoleRewards } from './levelRoleSyncService.js';
import { logEvent, EVENT_TYPES } from '../loggingService.js';
import { formatLogLine } from '../../utils/logging/logEmbeds.js';
import { Mutex } from '../../utils/mutex.js';
import { wrapServiceBoundary } from '../../utils/errorHandler.js';
import {
  generateLevelUpCardAttachment,
  generateLeaderboardCardAttachment,
} from '../../utils/levelingCard.js';

const EMERALD_COLOR = '#2ECC71';
const FIVE_MINUTES_MS = 5 * 60 * 1000;
const TICK_INTERVAL_MS = 30 * 1000;
const DEFAULT_LEADERBOARD_CHANNEL_ID = '1551963055888273408';

let schedulerStarted = false;
const completedScheduleKeys = new Set(); // in-process guard against overlapping ticks
const CATCH_UP_INTERVAL_MS = 60 * 60 * 1000;

export function getNextWeeklyResetDate(now = new Date()) {
  // Weekly reset: Every Sunday at 00:00 UTC (= Sunday 06:00 AM Bangladesh Time, UTC+6)
  const next = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    0, 0, 0, 0
  ));
  const daysUntilSunday = (7 - now.getUTCDay()) % 7;
  next.setUTCDate(next.getUTCDate() + daysUntilSunday);
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 7);
  }
  return next;
}

export function getPreviousWeeklyResetDate(now = new Date()) {
  // The most recent weekly reset at or before `now`.
  const next = getNextWeeklyResetDate(now);
  return new Date(next.getTime() - 7 * 24 * 60 * 60 * 1000);
}

export function getPreviousMonthlyResetDate(now = new Date()) {
  // The most recent monthly reset at or before `now`.
  const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 6, 0, 0, 0));
  if (thisMonth.getTime() <= now.getTime()) return thisMonth;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1, 6, 0, 0, 0));
}

export function getNextMonthlyResetDate(now = new Date()) {
  // Monthly reset: Every 1st of the month at 06:00 UTC (= 12:00 PM / noon Bangladesh Time, UTC+6)
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth();
  let candidate = new Date(Date.UTC(year, month, 1, 6, 0, 0, 0));
  if (candidate.getTime() <= now.getTime()) {
    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
    candidate = new Date(Date.UTC(year, month, 1, 6, 0, 0, 0));
  }
  return candidate;
}

export function formatCountdown(targetDate, now = new Date()) {
  const diffMs = Math.max(0, targetDate.getTime() - now.getTime());
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  return parts.join(' ');
}

export function getWeeklyXpCountdown(now = new Date()) {
  const nextReset = getNextWeeklyResetDate(now);
  return {
    nextReset,
    unixTimestamp: Math.floor(nextReset.getTime() / 1000),
    formatted: formatCountdown(nextReset, now),
    scheduleLabel: 'Every Sunday at 6:00 AM BST (00:00 UTC)',
  };
}

export function getMonthlyXpCountdown(now = new Date()) {
  const nextReset = getNextMonthlyResetDate(now);
  return {
    nextReset,
    unixTimestamp: Math.floor(nextReset.getTime() / 1000),
    formatted: formatCountdown(nextReset, now),
    scheduleLabel: '1st of every month at 06:00 UTC (12:00 PM BST)',
  };
}

function resolveHighlightChannel(guild, config) {
  const channelId =
    config?.leaderboardChannel ||
    config?.highlightChannel ||
    DEFAULT_LEADERBOARD_CHANNEL_ID;

  if (!channelId) return null;
  const ch = guild.channels.cache.get(String(channelId));
  if (ch && ch.isTextBased()) return ch;
  return null;
}

export async function sendPeriodTop10Highlight(client, guild, period = 'weekly') {
  const isMonthly = period === 'monthly';
  const field = isMonthly ? 'monthlyXp' : 'weeklyXp';
  const periodTitle = isMonthly ? 'Monthly XP' : 'Weekly XP';

  const config = await getLevelingConfig(client, guild.id);
  const channel = resolveHighlightChannel(guild, config);
  if (!channel) {
    logger.warn(`No text channel found for ${periodTitle} highlight in guild ${guild.id}`);
    return;
  }

  const perms = channel.permissionsFor(guild.members.me);
  if (!perms || !perms.has(['SendMessages', 'AttachFiles'])) {
    logger.warn(`Missing SendMessages/AttachFiles permission in channel ${channel.id}`);
    return;
  }

  const entries = await getGuildLevelEntries(client, guild.id);
  const sorted = [...entries]
    .sort((a, b) => (Number(b[field]) || 0) - (Number(a[field]) || 0))
    .slice(0, 10);

  const topValue = Math.max(1, Number(sorted[0]?.[field]) || 1);
  const enrichedRows = sorted.map((entry, idx) => {
    const member = guild.members.cache.get(entry.userId) || null;
    const user = member?.user || client.users.cache.get(entry.userId) || {
      id: entry.userId,
      username: entry.username || `member_${String(entry.userId).slice(-4)}`,
      displayAvatarURL: () => null,
    };
    const metricXp = Number(entry[field]) || 0;

    return {
      rank: idx + 1,
      userId: entry.userId,
      user,
      displayName: member?.displayName || entry.username || user.username,
      level: Number(entry.level) || 0,
      xp: metricXp,
      xpNeeded: topValue,
    };
  });

  const cardAttachment = await generateLeaderboardCardAttachment({
    guildName: `${guild.name} — Top 10 ${periodTitle}`,
    entries: enrichedRows,
  });

  const summaryLines = enrichedRows.length > 0
    ? enrichedRows.map((r) => `**#${r.rank}** <@${r.userId}> — **${r.xp.toLocaleString()}** ${periodTitle} (Lvl ${r.level})`).join('\n')
    : `No ${periodTitle} recorded this cycle.`;

  const embed = new EmbedBuilder()
    .setColor(EMERALD_COLOR)
    .setTitle(`🏆 Top 10 ${periodTitle} Highlight`)
    .setDescription(
      `Here are the Top 10 rankers before the **${periodTitle}** reset in **5 minutes** so rewards can be issued:\n\n${summaryLines}`
    )
    .setTimestamp();

  if (cardAttachment) {
    const fileName = `top10-${period}-highlight.png`;
    cardAttachment.setName(fileName);
    embed.setImage(`attachment://${fileName}`);
    await channel.send({ embeds: [embed], files: [cardAttachment] }).catch((err) => {
      logger.error(`Failed to send ${periodTitle} highlight card in ${channel.id}:`, err);
    });
  } else {
    await channel.send({ embeds: [embed] }).catch((err) => {
      logger.error(`Failed to send ${periodTitle} highlight embed in ${channel.id}:`, err);
    });
  }
}

async function runScheduledPeriodCycle(client, period, resetTimestampMs) {
  const isMonthly = period === 'monthly';
  const label = isMonthly ? 'Monthly XP' : 'Weekly XP';
  const resetIso = new Date(resetTimestampMs).toISOString();

  // Only one cycle per reset may run in this process (the scheduler ticks every 30 seconds).
  const cycleKey = `cycle:${period}:${resetTimestampMs}`;
  if (completedScheduleKeys.has(cycleKey)) return;
  completedScheduleKeys.add(cycleKey);

  logger.info(`Starting ${label} reset cycle for ${resetIso}`);
  for (const [, guild] of client.guilds.cache) {
    const state = await getPeriodResetState(client, guild.id);
    if (state[`${period}Highlight`] === resetIso || state[period] === resetIso) continue;
    await sendPeriodTop10Highlight(client, guild, period).catch((err) => {
      logger.error(`Error sending ${label} highlight for guild ${guild.id}:`, err);
    });
    await setPeriodResetState(client, guild.id, { ...state, [`${period}Highlight`]: resetIso });
  }

  const remainingMs = resetTimestampMs - Date.now();
  if (remainingMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, remainingMs));
  }

  logger.info(`Executing scheduled ${label} reset at ${new Date().toISOString()}`);
  for (const [, guild] of client.guilds.cache) {
    const state = await getPeriodResetState(client, guild.id);
    if (state[period] === resetIso) continue; // already done (e.g. before a restart)
    try {
      await resetPeriodXp(client, guild.id, period);
      await setPeriodResetState(client, guild.id, { ...state, [period]: resetIso });
    } catch (err) {
      logger.error(`Error resetting ${label} for guild ${guild.id}:`, err);
    }
  }
}

/**
 * Restart-proof safety net. If the bot was offline (or restarting) when a weekly / monthly reset was
 * due, the reset is performed now. The first time a server is seen there is no history, so the
 * current period is simply recorded as the baseline and nothing is wiped.
 */
export async function catchUpMissedResets(client, now = new Date()) {
  const boundaries = {
    weekly: getPreviousWeeklyResetDate(now).toISOString(),
    monthly: getPreviousMonthlyResetDate(now).toISOString(),
  };

  for (const [, guild] of client.guilds.cache) {
    try {
      const state = await getPeriodResetState(client, guild.id);
      const next = { ...state };
      let changed = false;

      for (const period of ['weekly', 'monthly']) {
        const due = boundaries[period];
        if (!state[period]) {
          next[period] = due; // first run for this server: remember the baseline only
          changed = true;
        } else if (state[period] < due) {
          logger.info(`Catching up missed ${period} XP reset (due ${due}) for guild ${guild.id}`);
          await resetPeriodXp(client, guild.id, period);
          next[period] = due;
          changed = true;
        }
      }

      if (changed) await setPeriodResetState(client, guild.id, next);
    } catch (err) {
      logger.error(`Error catching up XP resets for guild ${guild.id}:`, err);
    }
  }
}

export function startXpResetScheduler(client) {
  if (schedulerStarted || !client) return;
  schedulerStarted = true;

  const checkSchedules = async () => {
    try {
      const now = new Date();

      const nextWeekly = getNextWeeklyResetDate(now);
      const weeklyHighlightTime = nextWeekly.getTime() - FIVE_MINUTES_MS;
      if (now.getTime() >= weeklyHighlightTime && now.getTime() <= nextWeekly.getTime()) {
        await runScheduledPeriodCycle(client, 'weekly', nextWeekly.getTime());
      }

      const nextMonthly = getNextMonthlyResetDate(now);
      const monthlyHighlightTime = nextMonthly.getTime() - FIVE_MINUTES_MS;
      if (now.getTime() >= monthlyHighlightTime && now.getTime() <= nextMonthly.getTime()) {
        await runScheduledPeriodCycle(client, 'monthly', nextMonthly.getTime());
      }
    } catch (err) {
      logger.error('Error in XP reset scheduler tick:', err);
    }
  };

  // Catch up on anything missed while the bot was offline, then keep checking hourly
  // (covers long outages and a bot that stayed up across a boundary but missed the window).
  catchUpMissedResets(client).catch((err) => logger.error('Error catching up XP resets:', err));
  setInterval(
    () => catchUpMissedResets(client).catch((err) => logger.error('Error catching up XP resets:', err)),
    CATCH_UP_INTERVAL_MS
  );

  checkSchedules();
  setInterval(checkSchedules, TICK_INTERVAL_MS);
  logger.info('XP weekly & monthly reset scheduler initialized (restart-proof).');
}

export const addXp = wrapServiceBoundary(async function addXp(
  client,
  guild,
  member,
  xpToAdd,
  options = {}
) {
  const lockKey = `leveling:${guild.id}:${member.user.id}`;
  return await Mutex.runExclusive(lockKey, async () => {
    if (!xpToAdd || xpToAdd <= 0) {
      return null;
    }

    const config = await getLevelingConfig(client, guild.id);

    if (!config.enabled) {
      return null;
    }

    const source = options.source || 'message';
    const pipelineResult =
      options.skipPipeline === true
        ? {
            allowed: true,
            awardedXp: Math.max(0, Math.floor(Number(xpToAdd) || 0)),
            multiplier: 1,
            appliedBoosts: [],
            capped: false,
          }
        : await computeAwardedXp({
            client,
            guild,
            member,
            channel: options.channel || null,
            source,
            baseXp: xpToAdd,
            config,
            now: options.now || new Date(),
            eventKey: options.eventKey,
          });

    if (!pipelineResult?.allowed || !pipelineResult.awardedXp || pipelineResult.awardedXp <= 0) {
      return null;
    }

    const finalXp = Math.max(0, Math.floor(Number(pipelineResult.awardedXp) || 0));
    const curveConfig = config.curveConfig || null;

    const levelData = await getUserLevelData(client, guild.id, member.user.id);
    const initialLevel = levelData.level;

    levelData.xp += finalXp;
    levelData.totalXp += finalXp;
    levelData.weeklyXp = (Number(levelData.weeklyXp) || 0) + finalXp;
    levelData.monthlyXp = (Number(levelData.monthlyXp) || 0) + finalXp;
    levelData.lastMessage = Date.now();

    let xpNeededForNextLevel = getXpForLevel(levelData.level, curveConfig);
    let didLevelUp = false;

    while (levelData.xp >= xpNeededForNextLevel && levelData.level < 1000) {
      levelData.xp -= xpNeededForNextLevel;
      levelData.level += 1;
      didLevelUp = true;
      xpNeededForNextLevel = getXpForLevel(levelData.level, curveConfig);

      logger.info(`✦ ${member.user.tag} leveled up to level ${levelData.level} in ${guild.name}`);
    }

    let roleSyncResult = null;
    if (didLevelUp) {
      roleSyncResult = await syncLevelRoleRewards({
        guild,
        member,
        level: levelData.level,
        config,
        highestOnly: Boolean(options.highestOnly),
      });

      if (config.announceLevelUp && options.announce !== false) {
        await sendLevelUpAnnouncement(guild, member, levelData, config, initialLevel);
      }

      try {
        await logEvent({
          client,
          guildId: guild.id,
          eventType: EVENT_TYPES.LEVELING_LEVELUP,
          data: {
            title: 'Level Up',
            lines: [
              formatLogLine('Member', `${member.user.tag} (\`${member.user.id}\`)`),
              formatLogLine('Source', source),
              formatLogLine('Level Transition', `${initialLevel} ➔ ${levelData.level}`),
              formatLogLine('Levels Gained', (levelData.level - initialLevel).toString()),
              formatLogLine('Total XP', levelData.totalXp.toString()),
            ],
            userId: member.user.id,
          },
        });
      } catch (logError) {
        logger.debug('Failed to log leveling event:', logError.message);
      }
    }

    await saveUserLevelData(client, guild.id, member.user.id, levelData);

    return {
      oldLevel: initialLevel,
      level: levelData.level,
      xp: levelData.xp,
      totalXp: levelData.totalXp,
      weeklyXp: levelData.weeklyXp,
      monthlyXp: levelData.monthlyXp,
      xpNeeded: getXpToNextLevel(levelData.level, curveConfig),
      awardedXp: finalXp,
      multiplier: pipelineResult.multiplier ?? 1,
      appliedBoosts: pipelineResult.appliedBoosts ?? [],
      capped: Boolean(pipelineResult.capped),
      leveledUp: didLevelUp,
      roleSyncResult,
    };
  });
}, {
  service: 'xpSystem',
  operation: 'addXp',
  userMessage: 'Failed to award XP. Please try again.',
});

export async function syncMemberLevelRoleRewards(guild, member, level, config = null, highestOnly = false) {
  const resolvedConfig = config || (await getLevelingConfig(guild.client, guild.id));
  const rules = normalizeRoleRewardRules(
    resolvedConfig?.roleRewardRules,
    resolvedConfig?.roleRewards
  );
  if (rules.length === 0) {
    return { added: [], removed: [], failures: [] };
  }

  return await syncLevelRoleRewards({
    guild,
    member,
    level,
    config: { ...resolvedConfig, roleRewardRules: rules },
    highestOnly,
  });
}

async function sendLevelUpAnnouncement(guild, member, levelData, config, oldLevel) {
  try {
    const levelUpChannel = config.levelUpChannel
      ? guild.channels.cache.get(config.levelUpChannel)
      : guild.systemChannel;

    if (!levelUpChannel || !levelUpChannel.isTextBased()) {
      return;
    }

    const permissions = levelUpChannel.permissionsFor(guild.members.me);
    if (!permissions || !permissions.has(['SendMessages', 'AttachFiles'])) {
      logger.warn(`Missing permissions to send level-up card in ${levelUpChannel.id}`);
      return;
    }

    const nextXp = getXpToNextLevel(levelData.level, config.curveConfig || null);
    const message = (config.levelUpMessage || '{user} leveled up from **{oldLevel}** ➔ **{level}**!')
      .replace(/{user}/g, member.toString())
      .replace(/{oldLevel}/g, oldLevel)
      .replace(/{level}/g, levelData.level)
      .replace(/{xp}/g, levelData.xp)
      .replace(/{xpNeeded}/g, nextXp);

    const cardAttachment = await generateLevelUpCardAttachment({
      user: member.user,
      displayName: member.displayName,
      oldLevel,
      newLevel: levelData.level,
    });

    const embed = new EmbedBuilder()
      .setColor(EMERALD_COLOR)
      .setTitle('Level Up')
      .setDescription(message)
      .setThumbnail(member.user.displayAvatarURL({ extension: 'png', size: 128 }));

    if (cardAttachment) {
      const fileName = cardAttachment.name || 'levelup-card.png';
      cardAttachment.setName(fileName);
      embed.setImage(`attachment://${fileName}`);
    }

    await levelUpChannel.send({
      embeds: [embed],
      files: cardAttachment ? [cardAttachment] : [],
    }).catch(error => {
      logger.error(`Failed to send level up message in channel ${levelUpChannel.id}:`, error);
    });
  } catch (error) {
    logger.error('Error sending level up announcement:', error);
  }
}
