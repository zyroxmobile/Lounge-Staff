import { computeAwardedXp } from './xpPipeline.js';
import { logger } from '../../utils/logger.js';

const ACTIVE_SESSIONS = new Map();

function sessionKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

export function isVoiceStateEligible(voiceState, guild) {
  if (!voiceState?.channelId || !voiceState.channel) return false;

  if (
    guild?.afkChannelId &&
    voiceState.channelId === guild.afkChannelId
  ) {
    return false;
  }

  if (
    voiceState.selfMute ||
    voiceState.selfDeaf ||
    voiceState.serverMute ||
    voiceState.serverDeaf
  ) {
    return false;
  }

  return true;
}

export function countEligibleParticipants(channel) {
  if (!channel?.members) return 0;

  let count = 0;

  for (const member of channel.members.values()) {
    if (member.user?.bot) continue;

    const voice = member.voice;

    if (
      !voice ||
      voice.selfMute ||
      voice.selfDeaf ||
      voice.serverMute ||
      voice.serverDeaf
    ) {
      continue;
    }

    count += 1;
  }

  return count;
}

export function trackVoiceStateUpdate(
  oldState,
  newState,
  nowMs = Date.now()
) {
  const member = newState?.member || oldState?.member;
  const guild = newState?.guild || oldState?.guild;

  if (!member || !guild || member.user?.bot) {
    return { action: 'ignore' };
  }

  const key = sessionKey(guild.id, member.id);
  const eligibleNow = isVoiceStateEligible(newState, guild);
  const existing = ACTIVE_SESSIONS.get(key);

  if (eligibleNow && !existing) {
    ACTIVE_SESSIONS.set(key, {
      guildId: guild.id,
      userId: member.id,
      channelId: newState.channelId,
      startedAt: nowMs,
      lastSettledAt: nowMs,
      lastVoiceStatsAt: nowMs,
    });

    return { action: 'started', key };
  }

  if (
    eligibleNow &&
    existing &&
    existing.channelId !== newState.channelId
  ) {
    const endedSession = { ...existing };

    ACTIVE_SESSIONS.set(key, {
      guildId: guild.id,
      userId: member.id,
      channelId: newState.channelId,
      startedAt: nowMs,
      lastSettledAt: nowMs,
      lastVoiceStatsAt: nowMs,
    });

    return {
      action: 'ended',
      key,
      session: endedSession,
      moved: true,
    };
  }

  if (!eligibleNow && existing) {
    ACTIVE_SESSIONS.delete(key);

    return {
      action: 'ended',
      session: existing,
    };
  }

  return { action: 'noop' };
}

export function computeVoiceSessionAward({
  session,
  member,
  channel,
  config = {},
  nowMs = Date.now(),
}) {
  if (!session || !member || !channel) {
    return {
      allowed: false,
      xp: 0,
      reason: 'missing_context',
    };
  }

  if (
    !config?.enabled ||
    config?.sources?.voice === false
  ) {
    return {
      allowed: false,
      xp: 0,
      reason: 'source_voice_disabled',
    };
  }

  const minSessionMs = Math.max(
    60_000,
    Number(config.voiceMinSessionMs ?? 60_000) || 60_000
  );

  const elapsedMs = Math.max(
    0,
    nowMs - (session.lastSettledAt || session.startedAt)
  );

  if (elapsedMs < minSessionMs) {
    return {
      allowed: false,
      xp: 0,
      reason: 'session_too_short',
    };
  }

  let participantCount = countEligibleParticipants(channel);

  // On leave/move, Discord may already have removed the member
  // from the channel cache. Count their old eligible state.
  const memberVoice = member.voice;

  const memberWasEligibleHere =
    memberVoice?.channelId === channel.id &&
    !memberVoice.selfMute &&
    !memberVoice.selfDeaf &&
    !memberVoice.serverMute &&
    !memberVoice.serverDeaf &&
    !member.user?.bot;

  if (
    memberWasEligibleHere &&
    !channel.members?.has?.(member.id)
  ) {
    participantCount += 1;
  }

  const minutes = Math.max(
    1,
    Math.floor(elapsedMs / 60_000)
  );

  const perMinMin = Math.max(
    1,
    Number(config.voiceXpPerMinuteMin ?? 4) || 4
  );

  const perMinMax = Math.max(
    perMinMin,
    Number(config.voiceXpPerMinuteMax ?? 8) || 8
  );

  const result = computeAwardedXp({
    source: 'voice',
    guildId: session.guildId,
    userId: session.userId,
    isBot: Boolean(member.user?.bot),
    channel,
    memberRoleIds: [
      ...(member.roles?.cache?.keys?.() || []),
    ],
    voiceState: member.voice,
    participantCount,
    eventKey:
      `vc:${session.guildId}:${session.userId}:${Math.floor(nowMs / 60_000)}`,
    config,
    baseXpRange: {
      min: perMinMin * minutes,
      max: perMinMax * minutes,
    },
    nowMs,
  });

  if (result.allowed) {
    session.lastSettledAt = nowMs;

    logger.debug?.('[voiceXp] awarded session XP', {
      guildId: session.guildId,
      userId: session.userId,
      minutes,
      xp: result.xp,
    });
  }

  return result;
}

export function getActiveVoiceSessions() {
  return [...ACTIVE_SESSIONS.values()];
}
