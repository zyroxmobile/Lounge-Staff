export const BOOST_STACKING_POLICIES = Object.freeze({
  HIGHEST: 'highest',
  ADDITIVE: 'additive',
  MULTIPLICATIVE: 'multiplicative',
});

export function isBoostActive(boost, nowMs = Date.now()) {
  if (!boost || boost.enabled === false) return false;
  const startsAt = boost.startsAt ? Date.parse(boost.startsAt) : null;
  const endsAt = boost.endsAt ? Date.parse(boost.endsAt) : null;
  if (startsAt !== null && Number.isFinite(startsAt) && nowMs < startsAt) return false;
  if (endsAt !== null && Number.isFinite(endsAt) && nowMs > endsAt) return false;
  return true;
}

export function collectApplicableBoosts({ config = {}, channelId = null, roleIds = [], nowMs = Date.now() }) {
  const roles = new Set(roleIds || []);
  const boosts = [];

  const roleMultipliers = config.roleMultipliers || {};
  for (const [roleId, mult] of Object.entries(roleMultipliers)) {
    if (roles.has(roleId) && Number(mult) > 0) {
      boosts.push({ source: `role:${roleId}`, multiplier: Number(mult) });
    }
  }

  const channelMultipliers = config.channelMultipliers || {};
  if (channelId && Number(channelMultipliers[channelId]) > 0) {
    boosts.push({ source: `channel:${channelId}`, multiplier: Number(channelMultipliers[channelId]) });
  }

  const temporaryBoosts = Array.isArray(config.temporaryBoosts) ? config.temporaryBoosts : [];
  for (const boost of temporaryBoosts) {
    if (!isBoostActive(boost, nowMs)) continue;
    const matchesChannel = !boost.channelId || boost.channelId === channelId;
    const matchesRole = !boost.roleId || roles.has(boost.roleId);
    if (matchesChannel && matchesRole && Number(boost.multiplier) > 0) {
      boosts.push({
        source: boost.label || boost.id || 'event',
        multiplier: Number(boost.multiplier),
      });
    }
  }

  return boosts;
}

export function applyXpBoosts({
  baseXp,
  config = {},
  channelId = null,
  roleIds = [],
  nowMs = Date.now(),
}) {
  const safeBase = Math.max(0, Number(baseXp) || 0);
  const boosts = collectApplicableBoosts({ config, channelId, roleIds, nowMs });
  const policy = Object.values(BOOST_STACKING_POLICIES).includes(config.boostStackingPolicy)
    ? config.boostStackingPolicy
    : BOOST_STACKING_POLICIES.HIGHEST;

  let effectiveMultiplier = 1;
  if (boosts.length > 0) {
    if (policy === BOOST_STACKING_POLICIES.ADDITIVE) {
      const extra = boosts.reduce((sum, b) => sum + Math.max(0, b.multiplier - 1), 0);
      effectiveMultiplier = 1 + extra;
    } else if (policy === BOOST_STACKING_POLICIES.MULTIPLICATIVE) {
      effectiveMultiplier = boosts.reduce((prod, b) => prod * b.multiplier, 1);
    } else {
      effectiveMultiplier = Math.max(1, ...boosts.map((b) => b.multiplier));
    }
  }

  let finalXp = Math.round(safeBase * effectiveMultiplier);
  const maxXpCap =
    config.maxXpPerAward === null || config.maxXpPerAward === undefined
      ? null
      : Math.max(0, Number(config.maxXpPerAward) || 0);

  let capped = false;
  if (maxXpCap !== null && finalXp > maxXpCap) {
    finalXp = maxXpCap;
    capped = true;
  }

  return {
    baseXp: safeBase,
    finalXp,
    effectiveMultiplier,
    policy,
    capped,
    appliedBoosts: boosts,
  };
}
