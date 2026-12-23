/**
 * Shared XP progression curve helpers.
 *
 * The level parameter represents the member's CURRENT level.
 * The result is the XP required to reach the next level.
 *
 * The exponential progression has been replaced with a power curve:
 * XP required = baseXp * (current level + 1) ^ 1.5
 *
 * This provides steadily increasing requirements without exponential
 * overflow at higher levels.
 */

export const XP_CURVES = Object.freeze({
  LINEAR: 'linear',
  EXPONENTIAL: 'exponential',
  FLAT: 'flat',
});

const DEFAULTS = Object.freeze({
  curve: XP_CURVES.EXPONENTIAL,
  baseXp: 100,
  multiplier: 1.2,
  linearStep: 150,
  maxLevel: 1000,
});

const POWER_EXPONENT = 1.5;

function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function normalizeCurveConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};

  const curve = Object.values(XP_CURVES).includes(source.curve)
    ? source.curve
    : DEFAULTS.curve;

  const baseXp = Math.max(
    1,
    Math.min(
      1_000_000_000,
      Math.floor(finiteNumber(source.baseXp, DEFAULTS.baseXp))
    )
  );

  const multiplier = Math.max(
    1,
    Math.min(100, finiteNumber(source.multiplier, DEFAULTS.multiplier))
  );

  const linearStep = Math.max(
    1,
    Math.min(
      1_000_000_000,
      Math.floor(finiteNumber(source.linearStep, DEFAULTS.linearStep))
    )
  );

  // The current database/runtime contract has a hard ceiling of 1000.
  // Do not advertise unlimited progression until every storage and
  // level-mutation path has been upgraded to support it.
  const rawMax = source.maxLevel;

  let maxLevel;

  if (
    rawMax === undefined ||
    rawMax === null ||
    rawMax === 0 ||
    rawMax === '' ||
    (
      typeof rawMax === 'string' &&
      rawMax.toLowerCase() === 'unlimited'
    )
  ) {
    maxLevel = DEFAULTS.maxLevel;
  } else {
    const parsed = Number(rawMax);

    maxLevel =
      Number.isFinite(parsed) && parsed > 0
        ? Math.min(1000, Math.floor(parsed))
        : DEFAULTS.maxLevel;
  }

  return {
    curve,
    baseXp,
    multiplier,
    linearStep,
    maxLevel,
  };
}

export function getXpForLevel(level, rawConfig = {}) {
  const lvl = Math.max(
    0,
    Math.floor(finiteNumber(level, 0))
  );

  const cfg = normalizeCurveConfig(rawConfig);

  if (lvl > cfg.maxLevel) {
    return getXpForLevel(cfg.maxLevel, cfg);
  }

  let threshold;

  switch (cfg.curve) {
    case XP_CURVES.FLAT:
      threshold = cfg.baseXp;
      break;

    case XP_CURVES.LINEAR:
      threshold = cfg.baseXp + lvl * cfg.linearStep;
      break;

    case XP_CURVES.EXPONENTIAL:
    default:
      // Power curve: 100 * (level + 1)^1.5 by default.
      // The +1 ensures level 0 requires baseXp.
      threshold =
        cfg.baseXp * Math.pow(lvl + 1, POWER_EXPONENT);
      break;
  }

  if (!Number.isFinite(threshold)) {
    return Number.MAX_SAFE_INTEGER;
  }

  return Math.max(
    1,
    Math.min(Number.MAX_SAFE_INTEGER, Math.round(threshold))
  );
}

export function getLevelProgress(xp, level, rawConfig = {}) {
  const cfg = normalizeCurveConfig(rawConfig);

  const currentLevel = Math.max(
    0,
    Math.floor(finiteNumber(level, 0))
  );

  const currentXp = Math.max(
    0,
    Math.floor(finiteNumber(xp, 0))
  );

  const atCap = currentLevel >= cfg.maxLevel;

  if (atCap) {
    return {
      level: currentLevel,
      currentXp,
      xpNeeded: 0,
      percentage: 100,
      isMaxLevel: true,
    };
  }

  const xpNeeded = getXpForLevel(
    currentLevel,
    cfg
  );

  const percentage = Math.max(
    0,
    Math.min(
      100,
      Math.floor((currentXp / xpNeeded) * 100)
    )
  );

  return {
    level: currentLevel,
    currentXp,
    xpNeeded,
    percentage,
    isMaxLevel: false,
  };
}
