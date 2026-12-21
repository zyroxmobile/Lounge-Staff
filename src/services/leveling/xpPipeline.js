
import { getXpForLevel, normalizeCurveConfig } from './xpCurve.js';
import { XpEligibilityService } from './xpEligibility.js';
import { applyXpBoosts } from './xpBoosts.js';

export const sharedEligibility = new XpEligibilityService();

function toTimestamp(value, fallback = Date.now()) {
  if (value instanceof Date) {
    const parsed = value.getTime();
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getRoleIds(member, suppliedRoleIds) {
  if (Array.isArray(suppliedRoleIds)) {
    return suppliedRoleIds.map(String);
  }

  return [...(member?.roles?.cache?.keys?.() || [])].map(String);
}

function getBaseXp({ baseXp, baseXpRange, config, source }) {
  if (baseXp !== undefined && baseXp !== null) {
    return Math.max(0, Math.floor(Number(baseXp) || 0));
  }

  const sourceRange =
    source === 'reaction'
      ? config.reactionXpRange
      : source === 'voice'
        ? {
            min: config.voiceXpPerMinuteMin,
            max: config.voiceXpPerMinuteMax,
          }
        : config.xpRange || config.xpPerMessage;

  const range = baseXpRange || sourceRange || {};

  const min = Math.max(
    0,
    Math.floor(Number(range.min ?? config.minXp ?? 15) || 0)
  );

  const max = Math.max(
    min,
    Math.floor(Number(range.max ?? config.maxXp ?? min) || min)
  );

  return min + Math.floor(Math.random() * (max - min + 1));
}

/**
 * Shared XP calculation and eligibility pipeline.
 *
 * Supports both the explicit context shape and the older xpSystem.addXp
 * call shape: { client, guild, member, channel, baseXp, now }.
 */
export function computeAwardedXp(input = {}) {
  const {
    source = 'message',
    config = {},
    baseXp,
    baseXpRange = null,
    eventKey = null,
  } = input;

  const guild = input.guild || null;
  const member = input.member || null;
  const message = input.message || null;

  const guildId = String(input.guildId || guild?.id || '');
  const userId = String(
    input.userId || member?.id || member?.user?.id || ''
  );

  const channel = input.channel || message?.channel || null;
  const memberRoleIds = getRoleIds(member, input.memberRoleIds);
  const isBot = input.isBot ?? Boolean(member?.user?.bot);

  const content = input.content ?? message?.content ?? '';
  const lastContent = input.lastContent ?? '';

  const voiceState = input.voiceState ?? member?.voice ?? null;
  const participantCount = Number(input.participantCount) || 0;

  const nowMs = toTimestamp(input.nowMs ?? input.now);

  const denied = (reason, details = {}) => ({
    allowed: false,
    reason,
    xp: 0,
    awardedXp: 0,
    boost: null,
    appliedBoosts: [],
    multiplier: 1,
    capped: false,
    ...details,
  });

  if (!guildId || !userId) {
    return denied('missing_identity');
  }

  const eligibility = sharedEligibility.evaluate({
    source,
    guildId,
    userId,
    isBot,
    channel,
    memberRoleIds,
    content,
    lastContent,
    voiceState,
    participantCount,
    config,
    now: nowMs,
  });

  if (!eligibility.eligible) {
    return denied(eligibility.reason, {
      remainingMs: eligibility.remainingMs || 0,
      cooldownKey: eligibility.cooldownKey || null,
    });
  }

  // Prevent duplicate Discord event deliveries.
  if (
    eventKey &&
    sharedEligibility.isDuplicateEvent(
      String(eventKey),
      10 * 60 * 1000,
      nowMs
    )
  ) {
    return denied('duplicate_event');
  }

  const rawBaseXp = getBaseXp({
    baseXp,
    baseXpRange,
    config,
    source,
  });

  if (rawBaseXp <= 0) {
    return denied('zero_base_xp');
  }

  const boost = applyXpBoosts({
    baseXp: rawBaseXp,
    config,
    channelId: channel?.id ?? null,
    roleIds: memberRoleIds,
    nowMs,
  });

  if (eligibility.cooldownKey) {
    sharedEligibility.markCooldown(
      eligibility.cooldownKey,
      nowMs
    );
  }

  return {
    allowed: true,
    reason: 'ok',
    source,
    baseXp: rawBaseXp,
    xp: boost.finalXp,
    awardedXp: boost.finalXp,
    boost,
    multiplier: boost.effectiveMultiplier,
    appliedBoosts: boost.appliedBoosts,
    capped: Boolean(boost.capped),
    cooldownKey: eligibility.cooldownKey || null,
    cooldownMs: eligibility.cooldownMs || 0,
  };
}

export function getThresholdForNextLevel(currentLevel, config = {}) {
  const curveConfig = normalizeCurveConfig(
    config.curveConfig || config
  );

  const level = Math.max(
    0,
    Math.floor(Number(currentLevel) || 0)
  );

  const maxLevel = curveConfig.maxLevel ?? 1000;

  if (level >= maxLevel) return 0;

  return Math.max(
    1,
    getXpForLevel(level, curveConfig)
  );
}
