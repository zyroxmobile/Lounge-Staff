
import { logger } from '../utils/logger.js';

import { getLevelingConfig } from '../services/leveling/leveling.js';

import {
  trackVoiceStateUpdate,
  computeVoiceSessionAward,
  getActiveVoiceSessions,
} from '../services/leveling/voiceXp.js';

import { addXp } from '../services/leveling/xpSystem.js';
import { recordVoiceTime } from '../services/leveling/activityStats.js';

async function settleVoiceXpSession(
  client,
  session,
  guild,
  channel,
  nowMs = Date.now(),
  voiceStateOverride = null
) {
  if (!guild || !channel || !session) return;

  const member =
    guild.members.cache.get(session.userId) ||
    await guild.members.fetch(session.userId).catch(() => null);

  if (!member || member.user?.bot) return;

  const config = await getLevelingConfig(
    client,
    guild.id
  ).catch(() => null);

  if (!config?.enabled) return;

  // Record eligible voice duration independently of voice XP settings.
  const previousStatsAt =
    session.lastVoiceStatsAt || session.startedAt;

  const elapsedSeconds = Math.floor(
    Math.max(0, nowMs - previousStatsAt) / 1000
  );

  if (elapsedSeconds > 0) {
    // Advance before awaiting the database write to prevent overlapping
    // sweeper and leave handlers from counting the same interval twice.
    session.lastVoiceStatsAt = nowMs;

    try {
      await recordVoiceTime(
        client,
        guild.id,
        member.id,
        elapsedSeconds
      );
    } catch (error) {
      if (session.lastVoiceStatsAt === nowMs) {
        session.lastVoiceStatsAt = previousStatsAt;
      }

      throw error;
    }
  }

  if (config?.sources?.voice === false) return;

  const award = computeVoiceSessionAward({
    session,
    member: voiceStateOverride
      ? {
          ...member,
          voice: voiceStateOverride,
        }
      : member,
    channel,
    config,
    nowMs,
  });

  if (award.allowed && award.xp > 0) {
    await addXp(
      client,
      guild,
      member,
      award.xp,
      {
        source: 'voice',
        channel,

        // The voice session has already passed through the XP pipeline.
        skipPipeline: true,
        announce: true,
      }
    );
  }
}

export default {
  name: 'voiceStateUpdate',

  async execute(oldState, newState, client) {
    const member =
      newState?.member || oldState?.member;

    if (!member || member.user?.bot) return;

    const guild =
      newState?.guild || oldState?.guild;

    if (!guild) return;

    const guildId = guild.id;
    const nowMs = Date.now();

    try {
      const transition = trackVoiceStateUpdate(
        oldState,
        newState,
        nowMs
      );

      if (
        transition.action === 'ended' &&
        transition.session
      ) {
        const leftChannel =
          oldState?.channel ||
          guild.channels.cache.get(
            transition.session.channelId
          ) ||
          (
            transition.session.channelId
              ? await guild.channels
                  .fetch(transition.session.channelId)
                  .catch(() => null)
              : null
          );

        await settleVoiceXpSession(
          client,
          transition.session,
          guild,
          leftChannel,
          nowMs,
          oldState
        );
      }
    } catch (error) {
      logger.error(
        `Error in voice XP tracking for guild ${guildId}:`,
        error
      );
    }
  },
};

export function startVoiceXpSweeper(
  client,
  intervalMs = 60_000
) {
  const timer = setInterval(async () => {
    const nowMs = Date.now();
    const sessions = getActiveVoiceSessions();

    for (const session of sessions) {
      const guild = client.guilds.cache.get(
        session.guildId
      );

      if (!guild) continue;

      const channel = guild.channels.cache.get(
        session.channelId
      );

      if (!channel) continue;

      await settleVoiceXpSession(
        client,
        session,
        guild,
        channel,
        nowMs
      ).catch((error) => {
        logger.debug(
          '[voiceXpSweeper] settle failed:',
          error?.message || error
        );
      });
    }
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return timer;
}
