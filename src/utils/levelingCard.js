import { Jimp, JimpMime, loadFont } from 'jimp';
import { SANS_32_WHITE, SANS_16_WHITE } from 'jimp/fonts';
import { AttachmentBuilder } from 'discord.js';
import { logger } from './logger.js';

// Emerald/slate green theme matching the bot's green logo
const THEME = {
  bg: '#141F1B',
  accent: '#2ECC71',
  track: '#243830',
  border: '#2ECC71',
};

function hexToRgbaInt(hex, alpha = 255) {
  const clean = String(hex || THEME.bg).replace('#', '');
  const rgb = parseInt(clean.length === 6 ? clean : '141F1B', 16);
  const a = Math.max(0, Math.min(255, alpha));
  return (((rgb << 8) >>> 0) + a) >>> 0;
}

// Jimp's built-in bitmap fonts only support ASCII characters;
// strip/replace non-ASCII characters so they never render as "?".
function toSafeAscii(input, fallback = 'Member') {
  const raw = String(input ?? '');
  const cleaned = raw.replace(/[^\x20-\x7E]/g, '').trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function getCleanDisplayName(displayName, username) {
  const safeUser = toSafeAscii(username, 'Member');
  if (!displayName) return safeUser;
  const cleanedDisplay = toSafeAscii(displayName, '');
  // If displayName lost most of its characters (e.g., all kanji/symbols), use @username instead
  if (!cleanedDisplay || cleanedDisplay.length < Math.max(2, Math.floor(String(displayName).length * 0.5))) {
    return safeUser;
  }
  return cleanedDisplay;
}

function formatCompact(num) {
  const n = Number(num) || 0;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
}

async function fetchAvatarJimp(user, size = 128) {
  try {
    const url = user.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true });
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const avatar = await Jimp.fromBuffer(buf);
    avatar.resize({ w: size, h: size });
    return avatar;
  } catch (err) {
    logger.debug(`Could not fetch avatar for ${user?.id}:`, err.message);
    return null;
  }
}

export async function generateRankCardAttachment({ user, displayName, level, xp, xpNeeded, totalXp, rank }) {
  try {
    const width = 800;
    const height = 240;
    const card = new Jimp({ width, height, color: hexToRgbaInt(THEME.bg) });

    // Green right accent strip & top bar
    const accentStrip = new Jimp({ width: 160, height, color: hexToRgbaInt(THEME.accent) });
    card.composite(accentStrip, width - 160, 0);

    const topBar = new Jimp({ width, height: 6, color: hexToRgbaInt(THEME.accent) });
    card.composite(topBar, 0, 0);

    const avatar = await fetchAvatarJimp(user, 136);
    if (avatar) {
      const border = new Jimp({ width: 144, height: 144, color: hexToRgbaInt(THEME.border) });
      card.composite(border, 36, 48);
      card.composite(avatar, 40, 52);
    }

    const titleFont = await loadFont(SANS_32_WHITE);
    const bodyFont = await loadFont(SANS_16_WHITE);

    const safeName = getCleanDisplayName(displayName, user.username).slice(0, 22);
    const safeUsername = toSafeAscii(user.username, 'member');
    const safeNeeded = Math.max(1, Number(xpNeeded) || 100);
    const pct = Math.max(0, Math.min(100, Math.floor(((Number(xp) || 0) / safeNeeded) * 100)));

    card.print({ font: titleFont, x: 204, y: 42, text: safeName });
    card.print({ font: bodyFont, x: 204, y: 84, text: `@${safeUsername}` });
    card.print({
      font: bodyFont,
      x: 204,
      y: 116,
      text: `Level ${level ?? 0}   |   XP: ${formatCompact(xp)} / ${formatCompact(safeNeeded)}   |   Total: ${formatCompact(totalXp)}`
    });

    // Progress bar
    const barX = 204;
    const barY = 154;
    const barW = 400;
    const barH = 22;

    const barBg = new Jimp({ width: barW, height: barH, color: hexToRgbaInt(THEME.track) });
    card.composite(barBg, barX, barY);

    const fillW = Math.max(0, Math.round((pct / 100) * barW));
    if (fillW > 0) {
      const barFill = new Jimp({ width: fillW, height: barH, color: hexToRgbaInt(THEME.accent) });
      card.composite(barFill, barX, barY);
    }

    card.print({ font: bodyFont, x: barX, y: 186, text: `Progress: ${pct}%` });

    if (rank && rank > 0) {
      card.print({ font: titleFont, x: width - 142, y: 98, text: `#${rank}` });
    }

    const buffer = await card.getBuffer(JimpMime.png);
    return new AttachmentBuilder(buffer, { name: 'rank-card.png' });
  } catch (err) {
    logger.warn('Rank card generation failed, falling back to embed:', err.message);
    return null;
  }
}

export async function generateLevelUpCardAttachment({ user, displayName, oldLevel, newLevel }) {
  try {
    const width = 760;
    const height = 210;
    const card = new Jimp({ width, height, color: hexToRgbaInt(THEME.bg) });

    const accentStrip = new Jimp({ width: 140, height, color: hexToRgbaInt(THEME.accent) });
    card.composite(accentStrip, width - 140, 0);

    const topBar = new Jimp({ width, height: 6, color: hexToRgbaInt(THEME.accent) });
    card.composite(topBar, 0, 0);

    const avatar = await fetchAvatarJimp(user, 124);
    if (avatar) {
      const border = new Jimp({ width: 132, height: 132, color: hexToRgbaInt(THEME.border) });
      card.composite(border, 38, 39);
      card.composite(avatar, 42, 43);
    }

    const titleFont = await loadFont(SANS_32_WHITE);
    const bodyFont = await loadFont(SANS_16_WHITE);

    const startLvl = typeof oldLevel === 'number' ? oldLevel : Math.max(0, (Number(newLevel) || 1) - 1);
    const endLvl = typeof newLevel === 'number' ? newLevel : 1;
    const safeName = getCleanDisplayName(displayName, user.username).slice(0, 24);

    card.print({ font: titleFont, x: 196, y: 44, text: 'Level-up!' });
    card.print({ font: titleFont, x: 196, y: 92, text: `${startLvl} -> ${endLvl}` });
    card.print({
      font: bodyFont,
      x: 196,
      y: 146,
      text: `${safeName}  |  Lounge Staff`
    });

    const buffer = await card.getBuffer(JimpMime.png);
    return new AttachmentBuilder(buffer, { name: 'level-up.png' });
  } catch (err) {
    logger.warn('Level-up card generation failed, falling back to text:', err.message);
    return null;
  }
}
