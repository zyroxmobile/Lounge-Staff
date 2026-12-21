import { getXpForLevel, normalizeCurveConfig } from './xpCurve.js';
import { XpEligibilityService } from './xpEligibility.js';
import { applyXpBoosts } from './xpBoosts.js';

export const sharedEligibility = new XpEligibilityService();

export function computeAwardedXp({
  source = 'message',
  guildId,
  userId,
  isBot = false,
  channel = null,
  memberRoleIds = [],
  content = '',
  lastContent = '',
  voiceState = null,
  participantCount = 0,
  config = {},
  baseXpRange = null,
  baseXp = null,
  nowMs = Date.now(),
}) {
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
    return {
      allowed: false,
      reason: eligibility.reason,
      xp: 0,
      boost: null,
      cooldownKey: eligibility.cooldownKey || null,
    };
  }

  const configuredRange =
    baseXpRange || config.xpRange || config.xpPerMessage || {};

  const min = Math.max(
    1,
    Math.floor(Number(configuredRange.min ?? config.minXp ?? 15) || 15)
  );

  const max = Math.max(
    min,
    Math.floor(Number(configuredRange.max ?? config.maxXp ?? min) || min)
  );

  const rawBase =
    baseXp !== null && baseXp !== undefined
      ? Math.max(0, Math.floor(Number(baseXp) || 0))
      : min + Math.floor(Math.random() * (max - min + 1));

  const boost = applyXpBoosts({
    baseXp: rawBase,
    config,
    channelId: channel?.id ?? null,
    roleIds: memberRoleIds,
    nowMs,
  });

  return {
    allowed: true,
    reason: 'ok',
    xp: boost.finalXp,
    boost,
    cooldownKey: eligibility.cooldownKey,
    cooldownMs: eligibility.cooldownMs,
    source,
  };
}

export function getThresholdForNextLevel(currentLevel, config = {}) {
  const curveCfg = normalizeCurveConfig(config.curveConfig || config);
  const level = Math.max(0, Number(currentLevel) || 0);
  const configuredMaximum = curveCfg.maxLevel ?? 1000;

  if (level >= configuredMaximum) return 0;

  return Math.max(1, getXpForLevel(level, curveCfg));
}
