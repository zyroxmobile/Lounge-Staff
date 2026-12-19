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
  eventKey = null,
  config = {},
  baseXpRange = null,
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
    eventKey,
    config,
    now: nowMs,
  });

  if (!eligibility.eligible) {
    return { allowed: false, reason: eligibility.reason, xp: 0, boost: null };
  }

  const minXp = Math.max(1, Number(baseXpRange?.min ?? config.minXp ?? 15) || 15);
  const maxXp = Math.max(minXp, Number(baseXpRange?.max ?? config.maxXp ?? 25) || 25);
  const rawBase = minXp + Math.floor(Math.random() * (maxXp - minXp + 1));

  const boost = applyXpBoosts({
    baseXp: rawBase,
    config,
    channelId: channel?.id ?? null,
    roleIds: memberRoleIds,
    nowMs,
  });

  sharedEligibility.markCooldown(eligibility.cooldownKey, nowMs);

  return {
    allowed: true,
    reason: 'ok',
    xp: boost.finalXp,
    boost,
  };
}

export function getThresholdForNextLevel(currentLevel, config = {}) {
  const curveCfg = normalizeCurveConfig(config.curveConfig || config);
  return Math.max(1, getXpForLevel((Number(currentLevel) || 0) + 1, curveCfg));
}
