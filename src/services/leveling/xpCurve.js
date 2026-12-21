export const XP_CURVES = Object.freeze({
  LINEAR: 'linear',
  EXPONENTIAL: 'exponential',
  FLAT: 'flat',
});

export function normalizeCurveConfig(raw = {}) {
  const curve = Object.values(XP_CURVES).includes(raw.curve)
    ? raw.curve
    : XP_CURVES.EXPONENTIAL;

  const baseXp = Math.max(10, Number(raw.baseXp ?? 100) || 100);
  const multiplier = Math.max(0.1, Number(raw.multiplier ?? 1.2) || 1.2);
  const linearStep = Math.max(10, Number(raw.linearStep ?? 150) || 150);

  const parsedMaxLevel = Number(raw.maxLevel);

  const maxLevel =
    raw.maxLevel === null ||
    raw.maxLevel === undefined ||
    parsedMaxLevel === 0 ||
    !Number.isFinite(parsedMaxLevel)
      ? 1000
      : Math.max(1, Math.min(1000, Math.floor(parsedMaxLevel)));

  return {
    curve,
    baseXp,
    multiplier,
    linearStep,
    maxLevel,
  };
}

export function getXpForLevel(level, rawConfig = {}) {
  const lvl = Math.max(0, Math.floor(Number(level) || 0));

  if (lvl === 0) return 1;

  const cfg = normalizeCurveConfig(rawConfig);

  if (cfg.maxLevel !== null && lvl > cfg.maxLevel) {
    return getXpForLevel(cfg.maxLevel, cfg);
  }

  switch (cfg.curve) {
    case XP_CURVES.FLAT:
      return Math.round(cfg.baseXp * cfg.multiplier);

    case XP_CURVES.LINEAR:
      return Math.round(
        (cfg.baseXp + (lvl - 1) * cfg.linearStep) * cfg.multiplier
      );

    case XP_CURVES.EXPONENTIAL:
    default:
      return Math.round(cfg.baseXp * Math.pow(cfg.multiplier, lvl - 1));
  }
}

export function getLevelProgress(xp, level, rawConfig = {}) {
  const cfg = normalizeCurveConfig(rawConfig);
  const currentLevel = Math.max(0, Math.floor(Number(level) || 0));
  const configuredMaximum = cfg.maxLevel ?? 1000;
  const atCap = currentLevel >= configuredMaximum;

  if (atCap) {
    return {
      level: cfg.maxLevel,
      currentXp: Math.max(0, Number(xp) || 0),
      xpNeeded: 0,
      percentage: 100,
      isMaxLevel: true,
    };
  }

  const xpNeeded = Math.max(1, getXpForLevel(currentLevel, cfg));
  const currentXp = Math.max(0, Number(xp) || 0);

  const percentage = Math.max(
    0,
    Math.min(100, Math.floor((currentXp / xpNeeded) * 100))
  );

  return {
    level: currentLevel,
    currentXp,
    xpNeeded,
    percentage,
    isMaxLevel: false,
  };
}
