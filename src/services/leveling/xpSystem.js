// xpSystem.js

import { EmbedBuilder } from 'discord.js';
import { logger } from '../../utils/logger.js';
import {
  getLevelingConfig,
  getXpForLevel,
  mutateUserLevelData,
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
const completedScheduleKeys = new Set();
const CATCH_UP_INTERVAL_MS = 60 * 60 * 1000;

export function getNextWeeklyResetDate(now = new Date()) {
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
  const next = getNextWeeklyResetDate(now);

  return new Date(
    next.getTime() - 7 * 24 * 60 * 60 * 1000
  );
}

export function getPreviousMonthlyResetDate(now = new Date()) {
  const thisMonth = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    1,
    6, 0, 0, 0
  ));

  if (thisMonth.getTime() <= now.getTime()) {
    return thisMonth;
  }

  return new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth() - 1,
    1,
    6, 0, 0, 0
  ));
}

export function getNextMonthlyResetDate(now = new Date()) {
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth();

  let candidate = new Date(Date.UTC(
    year,
    month,
    1,
    6, 0, 0, 0
  ));

  if (candidate.getTime() <= now.getTime()) {
    month += 1;

    if (month > 11) {
      month = 0;
      year += 1;
    }

    candidate = new Date(Date.UTC(
      year,
      month,
      1,
      6, 0, 0, 0
    ));
  }

  return candidate;
}

export function formatCountdown(targetDate, now = new Date()) {
  const diffMs = Math.max(
    0,
    targetDate.getTime() - now.getTime()
  );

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

  const channel = guild.channels.cache.get(String(channelId));

  if (channel && channel.isTextBased()) {
    return channel;
  }

  return null;
}

export async function sendPeriodTop10Highlight(
  client,
  guild,
  period = 'weekly'
) {
  const isMonthly = period === 'monthly';
  const field = isMonthly ? 'monthlyXp' : 'weeklyXp';
  const periodTitle = isMonthly ? 'Monthly XP' : 'Weekly XP';

  const config = await getLevelingConfig(client, guild.id);
  const channel = resolveHighlightChannel(guild, config);

  if (!channel) {
    logger.warn(
      `No text channel found for ${periodTitle} highlight in guild ${guild.id}`
    );
    return;
  }

  const perms = channel.permissionsFor(guild.members.me);

  if (!perms || !perms.has(['SendMessages', 'AttachFiles'])) {
    logger.warn(
      `Missing SendMessages/AttachFiles permission in channel ${channel.id}`
    );
    return;
  }

  const entries = await getGuildLevelEntries(client, guild.id);

  const sorted = [...entries]
    .sort(
      (a, b) =>
        (Number(b[field]) || 0) - (Number(a[field]) || 0)
    )
    .slice(0, 10);

  const topValue = Math.max(
    1,
    Number(sorted[0]?.[field]) || 1
  );

  const enrichedRows = sorted.map((entry, index) => {
    const member = guild.members.cache.get(entry.userId) || null;

    const user =
      member?.user ||
      client.users.cache.get(entry.userId) || {
        id: entry.userId,
        username:
          entry.username ||
          `member_${String(entry.userId).slice(-4)}`,
        displayAvatarURL: () => null,
      };

    const metricXp = Number(entry[field]) || 0;

    return {
      rank: index + 1,
      userId: entry.userId,
      user,
      displayName:
        member?.displayName ||
        entry.username ||
        user.username,
      level: Number(entry.level) || 0,
      xp: metricXp,
      xpNeeded: topValue,
    };
  });

  const cardAttachment =
    await generateLeaderboardCardAttachment({
      guildName: `${guild.name} — Top 10 ${periodTitle}`,
      entries: enrichedRows,
    });

  const embed = new EmbedBuilder()
    .setColor(EMERALD_COLOR)
    .setTitle(`🏆 ${isMonthly ? 'Monthly' : 'Weekly'} XP Highlights`)
    .setDescription(
      enrichedRows.length > 0
        ? `A big congratulations to everyone in this cycle’s Top 10! Your activity has earned you a place among the server’s most active members. Keep it up, and let’s see who climbs the rankings next ${isMonthly ? 'month' : 'week'}!`
        : `There are no ${periodTitle} rankings to show this cycle. There’s always a new opportunity to climb the leaderboard!`
    )
    .setTimestamp();

  if (cardAttachment) {
    const fileName = `top10-${period}-highlight.png`;

    cardAttachment.setName(fileName);
    embed.setImage(`attachment://${fileName}`);

    await channel.send({
      embeds: [embed],
      files: [cardAttachment],
    }).catch((error) => {
      logger.error(
        `Failed to send ${periodTitle} highlight card in ${channel.id}:`,
        error
      );
    });
  } else {
    await channel.send({
      embeds: [embed],
    }).catch((error) => {
      logger.error(
        `Failed to send ${periodTitle} highlight embed in ${channel.id}:`,
        error
      );
    });
  }
}

const WEEKLY_XP_PRIZES = [
  65000,
  40000,
  25000,
  15000,
  15000,
  10000,
  10000,
  10000,
  10000,
];

async function awardWeeklyTopNine(client, guild, resetIso) {
  const state = await getPeriodResetState(client, guild.id);
  if (state.weeklyRewards === resetIso) return;

  const entries = await getGuildLevelEntries(client, guild.id);
  const ranked = [...entries]
    .filter((entry) => entry.userId !== guild.ownerId)
    .filter((entry) => Number(entry.weeklyXp) > 0)
    .sort((a, b) =>
      (Number(b.weeklyXp) || 0) - (Number(a.weeklyXp) || 0)
    );

  const winners = [];
  for (const entry of ranked) {
    if (winners.length >= WEEKLY_XP_PRIZES.length) break;

    const member =
      guild.members.cache.get(entry.userId) ||
      await guild.members.fetch(entry.userId).catch(() => null);

    if (!member || member.user?.bot) continue;

    winners.push({
      entry,
      member,
      amount: WEEKLY_XP_PRIZES[winners.length],
    });
  }

  let totalAwarded = 0;
  const lines = [];
  const medals = ['🥇', '🥈', '🥉'];
  const suffixes = ['st', 'nd', 'rd'];

  for (let index = 0; index < winners.length; index += 1) {
    const { member, amount } = winners[index];

    await addXp(client, guild, member, amount, {
      source: 'admin',
      skipPipeline: true,
      announce: false,
    });

    totalAwarded += amount;
    const place = index + 1;
    const suffix = suffixes[index] || 'th';
    const medal = medals[index] || '🔹';

    lines.push(
      `${medal} **${place}${suffix} Place:** ${member} — **${amount.toLocaleString()} XP Bonus**`
    );
  }

  // Persist the reward marker after all bonus awards have completed.
  await setPeriodResetState(client, guild.id, {
    ...state,
    weeklyRewards: resetIso,
  });

  const config = await getLevelingConfig(client, guild.id);
  const channel = resolveHighlightChannel(guild, config);
  if (!channel) return;

  const embed = new EmbedBuilder()
    .setColor(EMERALD_COLOR)
    .setTitle('🏆 Weekly Leaderboard — Community Winners!')
    .setDescription([
      'Another week, another leaderboard! Congratulations to our Top 9 community members. Your activity has earned you a place among this week’s winners!',
      '',
      ...lines,
      '',
      `✨ **${totalAwarded.toLocaleString()} bonus XP** has been credited directly to this week’s winners.`,
      '',
      'Thank you to everyone who took part and kept the community active. The weekly leaderboard has now reset — good luck in the new week!',
    ].join('\n'))
    .setTimestamp();

  await channel.send({ embeds: [embed] }).catch((error) => {
    logger.error(
      `Failed to send weekly XP rewards announcement in guild ${guild.id}:`,
      error
    );
  });
}

async function runScheduledPeriodCycle(
  client,
  period,
  resetTimestampMs
) {
  const isMonthly = period === 'monthly';
  const label = isMonthly ? 'Monthly XP' : 'Weekly XP';
  const resetIso = new Date(resetTimestampMs).toISOString();

  const cycleKey = `cycle:${period}:${resetTimestampMs}`;

  if (completedScheduleKeys.has(cycleKey)) return;

  completedScheduleKeys.add(cycleKey);

  logger.info(
    `Starting ${label} reset cycle for ${resetIso}`
  );

  for (const [, guild] of client.guilds.cache) {
    const state = await getPeriodResetState(client, guild.id);

    if (
      state[`${period}Highlight`] === resetIso ||
      state[period] === resetIso
    ) {
      continue;
    }

    await sendPeriodTop10Highlight(
      client,
      guild,
      period
    ).catch((error) => {
      logger.error(
        `Error sending ${label} highlight for guild ${guild.id}:`,
        error
      );
    });

    await setPeriodResetState(client, guild.id, {
      ...state,
      [`${period}Highlight`]: resetIso,
    });
  }

  const remainingMs = resetTimestampMs - Date.now();

  if (remainingMs > 0) {
    await new Promise((resolve) => {
      setTimeout(resolve, remainingMs);
    });
  }

  logger.info(
    `Executing scheduled ${label} reset at ${new Date().toISOString()}`
  );

  // Award weekly prizes from the completed week's earned-XP standings before
  // the weekly counters are cleared.
  if (period === 'weekly') {
    for (const [, guild] of client.guilds.cache) {
      await awardWeeklyTopNine(client, guild, resetIso).catch((error) => {
        logger.error(
          `Error awarding weekly XP prizes for guild ${guild.id}:`,
          error
        );
      });
    }
  }

  for (const [, guild] of client.guilds.cache) {
    const state = await getPeriodResetState(client, guild.id);

    if (state[period] === resetIso) continue;

    try {
      await resetPeriodXp(client, guild.id, period);

      await setPeriodResetState(client, guild.id, {
        ...state,
        [period]: resetIso,
      });
    } catch (error) {
      logger.error(
        `Error resetting ${label} for guild ${guild.id}:`,
        error
      );
    }
  }
}

/**
 * Performs missed resets after a bot restart or outage.
 */
export async function catchUpMissedResets(
  client,
  now = new Date()
) {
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
          next[period] = due;
          changed = true;
        } else if (state[period] < due) {
          logger.info(
            `Catching up missed ${period} XP reset (due ${due}) for guild ${guild.id}`
          );

          await resetPeriodXp(client, guild.id, period);

          next[period] = due;
          changed = true;
        }
      }

      if (changed) {
        await setPeriodResetState(client, guild.id, next);
      }
    } catch (error) {
      logger.error(
        `Error catching up XP resets for guild ${guild.id}:`,
        error
      );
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
      const weeklyHighlightTime =
        nextWeekly.getTime() - FIVE_MINUTES_MS;

      if (
        now.getTime() >= weeklyHighlightTime &&
        now.getTime() <= nextWeekly.getTime()
      ) {
        await runScheduledPeriodCycle(
          client,
          'weekly',
          nextWeekly.getTime()
        );
      }

      const nextMonthly = getNextMonthlyResetDate(now);
      const monthlyHighlightTime =
        nextMonthly.getTime() - FIVE_MINUTES_MS;

      if (
        now.getTime() >= monthlyHighlightTime &&
        now.getTime() <= nextMonthly.getTime()
      ) {
        await runScheduledPeriodCycle(
          client,
          'monthly',
          nextMonthly.getTime()
        );
      }
    } catch (error) {
      logger.error(
        'Error in XP reset scheduler tick:',
        error
      );
    }
  };

  catchUpMissedResets(client).catch((error) => {
    logger.error(
      'Error catching up XP resets:',
      error
    );
  });

  setInterval(
    () => {
      catchUpMissedResets(client).catch((error) => {
        logger.error(
          'Error catching up XP resets:',
          error
        );
      });
    },
    CATCH_UP_INTERVAL_MS
  );

  checkSchedules();
  setInterval(checkSchedules, TICK_INTERVAL_MS);

  logger.info(
    'XP weekly & monthly reset scheduler initialized (restart-proof).'
  );
}

export const addXp = wrapServiceBoundary(
  async function addXp(
    client,
    guild,
    member,
    xpToAdd,
    options = {}
  ) {
    const lockKey =
      `leveling:${guild.id}:${member.user.id}`;

    return await Mutex.runExclusive(
      lockKey,
      async () => {
        if (!xpToAdd || xpToAdd <= 0) {
          return null;
        }

        const config = await getLevelingConfig(
          client,
          guild.id
        );

        if (!config.enabled) {
          return null;
        }

        const source = options.source || 'message';

        const pipelineResult =
          options.skipPipeline === true
            ? {
                allowed: true,
                awardedXp: Math.max(
                  0,
                  Math.floor(Number(xpToAdd) || 0)
                ),
                multiplier: 1,
                appliedBoosts: [],
                capped: false,
              }
            : await computeAwardedXp({
                client,
                guild,
                member,
                channel: options.channel || null,
                message: options.message || null,
                content:
                  options.content ??
                  options.message?.content ??
                  '',
                source,
                baseXp: xpToAdd,
                config,
                now: options.now || new Date(),
                eventKey: options.eventKey,
              });

        if (
          !pipelineResult?.allowed ||
          !pipelineResult.awardedXp ||
          pipelineResult.awardedXp <= 0
        ) {
          return null;
        }

        const finalXp = Math.max(
          0,
          Math.floor(
            Number(pipelineResult.awardedXp) || 0
          )
        );

        const curveConfig = config.curveConfig || null;

        let initialLevel = 0;
        let didLevelUp = false;
        const gainedLevels = [];

        const configuredMaxLevel = Number(
          curveConfig?.maxLevel
        );

        const maxLevel =
          Number.isFinite(configuredMaxLevel) &&
          configuredMaxLevel > 0
            ? Math.min(
                1000,
                Math.floor(configuredMaxLevel)
              )
            : 1000;

        // Save XP and calculate levels atomically.
        const levelData = await mutateUserLevelData(
          client,
          guild.id,
          member.user.id,
          (current) => {
            const next = { ...current };

            initialLevel = next.level;

            next.xp += finalXp;
            next.totalXp += finalXp;

            // Weekly and monthly leaderboards measure earned activity only.
            // Manual/admin awards still affect total XP and levels, but are
            // excluded from period activity totals and highlights.
            if (['message', 'voice', 'reaction'].includes(source)) {
              next.weeklyXp =
                (Number(next.weeklyXp) || 0) + finalXp;

              next.monthlyXp =
                (Number(next.monthlyXp) || 0) + finalXp;
            }

            next.lastMessage = Date.now();

            let xpNeededForNextLevel = getXpForLevel(
              next.level,
              curveConfig
            );

            while (
              next.xp >= xpNeededForNextLevel &&
              next.level < maxLevel
            ) {
              next.xp -= xpNeededForNextLevel;
              next.level += 1;

              gainedLevels.push(next.level);

              xpNeededForNextLevel = getXpForLevel(
                next.level,
                curveConfig
              );
            }

            didLevelUp = gainedLevels.length > 0;

            return next;
          }
        );

        for (const reachedLevel of gainedLevels) {
          logger.info(
            `✦ ${member.user.tag} leveled up to level ${reachedLevel} in ${guild.name}`
          );
        }

        let roleSyncResult = null;

        if (didLevelUp) {
          try {
            roleSyncResult = await syncLevelRoleRewards({
              guild,
              member,
              level: levelData.level,
              config,
              highestOnly: options.highestOnly !== false,
            });
          } catch (roleError) {
            logger.error(
              'Failed to synchronize level reward roles:',
              roleError
            );

            roleSyncResult = {
              assigned: [],
              removed: [],
              skipped: [],
              failures: [
                {
                  reason: 'role_sync_error',
                  error: roleError?.message || String(roleError),
                },
              ],
            };
          }

          if (
            config.announceLevelUp &&
            options.announce !== false
          ) {
            await sendLevelUpAnnouncement(
              guild,
              member,
              levelData,
              config,
              initialLevel
            );
          }

          try {
            await logEvent({
              client,
              guildId: guild.id,
              eventType: EVENT_TYPES.LEVELING_LEVELUP,
              data: {
                title: 'Level Up',
                lines: [
                  formatLogLine(
                    'Member',
                    `${member.user.tag} (\`${member.user.id}\`)`
                  ),
                  formatLogLine('Source', source),
                  formatLogLine(
                    'Level Transition',
                    `${initialLevel} ➔ ${levelData.level}`
                  ),
                  formatLogLine(
                    'Levels Gained',
                    (levelData.level - initialLevel).toString()
                  ),
                  formatLogLine(
                    'Total XP',
                    levelData.totalXp.toString()
                  ),
                ],
                userId: member.user.id,
              },
            });
          } catch (logError) {
            logger.debug(
              'Failed to log leveling event:',
              logError.message
            );
          }
        }

        return {
          oldLevel: initialLevel,
          level: levelData.level,
          xp: levelData.xp,
          totalXp: levelData.totalXp,
          weeklyXp: levelData.weeklyXp,
          monthlyXp: levelData.monthlyXp,
          xpNeeded: getXpToNextLevel(
            levelData.level,
            curveConfig
          ),
          awardedXp: finalXp,
          multiplier: pipelineResult.multiplier ?? 1,
          appliedBoosts:
            pipelineResult.appliedBoosts ?? [],
          capped: Boolean(pipelineResult.capped),
          leveledUp: didLevelUp,
          roleSyncResult,
        };
      }
    );
  },
  {
    service: 'xpSystem',
    operation: 'addXp',
    userMessage: 'Failed to award XP. Please try again.',
  }
);

export async function syncMemberLevelRoleRewards(
  guild,
  member,
  level,
  config = null,
  highestOnly = true
) {
  const resolvedConfig =
    config ||
    (await getLevelingConfig(guild.client, guild.id));

  const rules = normalizeRoleRewardRules(
    resolvedConfig?.roleRewardRules,
    resolvedConfig?.roleRewards
  );

  if (rules.length === 0) {
    return {
      added: [],
      removed: [],
      failures: [],
    };
  }

  return await syncLevelRoleRewards({
    guild,
    member,
    level,
    config: {
      ...resolvedConfig,
      roleRewardRules: rules,
    },
    highestOnly,
  });
}

async function sendLevelUpAnnouncement(
  guild,
  member,
  levelData,
  config,
  oldLevel
) {
  try {
    const levelUpChannel = config.levelUpChannel
      ? guild.channels.cache.get(config.levelUpChannel)
      : guild.systemChannel;

    if (
      !levelUpChannel ||
      !levelUpChannel.isTextBased()
    ) {
      return;
    }

    const permissions = levelUpChannel.permissionsFor(
      guild.members.me
    );

    if (
      !permissions ||
      !permissions.has(['SendMessages', 'AttachFiles'])
    ) {
      logger.warn(
        `Missing permissions to send level-up card in ${levelUpChannel.id}`
      );
      return;
    }

    const nextXp = getXpToNextLevel(
      levelData.level,
      config.curveConfig || null
    );

    const message = (
      config.levelUpMessage ||
      '{user} leveled up from **{oldLevel}** ➔ **{level}**!'
    )
      .replace(/{user}/g, member.toString())
      .replace(/{oldLevel}/g, oldLevel)
      .replace(/{level}/g, levelData.level)
      .replace(/{xp}/g, levelData.xp)
      .replace(/{xpNeeded}/g, nextXp);

    const cardAttachment =
      await generateLevelUpCardAttachment({
        user: member.user,
        displayName: member.displayName,
        oldLevel,
        newLevel: levelData.level,
      });

    const embed = new EmbedBuilder()
      .setColor(EMERALD_COLOR)
      .setTitle('Level Up')
      .setDescription(message)
      .setThumbnail(
        member.user.displayAvatarURL({
          extension: 'png',
          size: 128,
        })
      );

    if (cardAttachment) {
      const fileName =
        cardAttachment.name || 'levelup-card.png';

      cardAttachment.setName(fileName);
      embed.setImage(`attachment://${fileName}`);
    }

    await levelUpChannel.send({
      embeds: [embed],
      files: cardAttachment ? [cardAttachment] : [],
    }).catch((error) => {
      logger.error(
        `Failed to send level up message in channel ${levelUpChannel.id}:`,
        error
      );
    });
  } catch (error) {
    logger.error(
      'Error sending level up announcement:',
      error
    );
  }
}
