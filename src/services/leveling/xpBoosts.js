export const BOOST_STACKING_POLICIES = Object.freeze({
  HIGHEST: 'highest',
  ADDITIVE: 'additive',
  MULTIPLICATIVE: 'multiplicative',
});

function validMultiplier(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 100 ? parsed : null;
}

function normalizeBoostConfig(config = {}) {
  const nested = config.xpBoosts || {};
  return {
    roles: nested.roles || config.roleMultipliers || {},
    channels: nested.channels || config.channelMultipliers || {},
    events: Array.isArray(nested.events)
      ? nested.events
      : Array.isArray(config.temporaryBoosts) ? config.temporaryBoosts : [],
    policy: nested.stackingPolicy || config.boostStackingPolicy || 'highest',
    cap: nested.maxXpPerAward ?? config.maxXpPerAward ?? null,
  };
}

export function isBoostActive(boost, nowMs = Date.now()) {
  if (!boost || boost.enabled === false) return false;

  const startsAt = boost.startsAt ? Date.parse(boost.startsAt) : null;
  const endsAt = boost.endsAt ? Date.parse(boost.endsAt) : null;

  if (boost.startsAt && !Number.isFinite(startsAt)) return false;
  if (boost.endsAt && !Number.isFinite(endsAt)) return false;
  if (startsAt !== null && nowMs < startsAt) return false;
  if (endsAt !== null && nowMs >= endsAt) return false;
  if (startsAt !== null && endsAt !== null && endsAt <= startsAt) return false;

  return true;
}

export function collectApplicableBoosts({
  config = {},
  channelId = null,
  roleIds = [],
  nowMs = Date.now(),
}) {
  const normalized = normalizeBoostConfig(config);
  const roles = new Set((roleIds || []).map(String));
  const boosts = [];

  for (const [roleId, multiplierValue] of Object.entries(normalized.roles)) {
    const multiplier = validMultiplier(multiplierValue);

    if (roles.has(String(roleId)) && multiplier !== null) {
      boosts.push({ source: `role:${roleId}`, multiplier });
    }
  }

  if (channelId && normalized.channels && typeof normalized.channels === 'object') {
    const multiplier = validMultiplier(normalized.channels[String(channelId)]);

    if (multiplier !== null) {
      boosts.push({ source: `channel:${channelId}`, multiplier });
    }
  }

  for (const boost of normalized.events) {
    if (!isBoostActive(boost, nowMs)) continue;

    const multiplier = validMultiplier(boost.multiplier);
    if (multiplier === null) continue;

    const matchesChannel =
      !boost.channelId || String(boost.channelId) === String(channelId);
    const matchesRole =
      !boost.roleId || roles.has(String(boost.roleId));

    if (matchesChannel && matchesRole) {
      boosts.push({
        source: boost.label || boost.id || 'temporary-event',
        multiplier,
      });
    }
  }

  const globalMultiplier = validMultiplier(config.xpMultiplier);

  if (globalMultiplier !== null && globalMultiplier !== 1) {
    boosts.push({ source: 'global', multiplier: globalMultiplier });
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
  const safeBase = Math.max(0, Math.floor(Number(baseXp) || 0));
  const normalized = normalizeBoostConfig(config);

  const boosts = collectApplicableBoosts({
    config,
    channelId,
    roleIds,
    nowMs,
  });

  const policy = Object.values(BOOST_STACKING_POLICIES).includes(normalized.policy)
    ? normalized.policy
    : BOOST_STACKING_POLICIES.HIGHEST;

  let effectiveMultiplier = 1;

  if (boosts.length > 0) {
    if (policy === BOOST_STACKING_POLICIES.ADDITIVE) {
      effectiveMultiplier = 1 + boosts.reduce(
        (sum, boost) => sum + Math.max(0, boost.multiplier - 1),
        0
      );
    } else if (policy === BOOST_STACKING_POLICIES.MULTIPLICATIVE) {
      effectiveMultiplier = boosts.reduce(
        (product, boost) => product * boost.multiplier,
        1
      );
    } else {
      effectiveMultiplier = Math.max(
        1,
        ...boosts.map((boost) => boost.multiplier)
      );
    }
  }

  // Prevent excessive multiplicative rules from overflowing.
  effectiveMultiplier = Math.min(
    1_000_000,
    Number.isFinite(effectiveMultiplier) ? effectiveMultiplier : 1_000_000
  );

  let finalXp = Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.round(safeBase * effectiveMultiplier)
  );

  const parsedCap = Number(normalized.cap);

  const cap =
    normalized.cap === null ||
    normalized.cap === undefined ||
    normalized.cap === '' ||
    !Number.isFinite(parsedCap) ||
    parsedCap <= 0
      ? null
      : Math.floor(parsedCap);

  const capped = cap !== null && finalXp > cap;

  if (capped) finalXp = cap;

  return {
    baseXp: safeBase,
    finalXp: Math.max(0, finalXp),
    effectiveMultiplier,
    policy,
    capped,
    appliedBoosts: boosts,
  };
}
