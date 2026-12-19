import { Jimp, JimpMime, loadFont, measureText } from 'jimp';
import { SANS_32_WHITE, SANS_16_WHITE } from 'jimp/fonts';
import { AttachmentBuilder } from 'discord.js';
import { logger } from './logger.js';

const THEME = {
  bg: '#111816',
  panel: '#182320',
  panelAlt: '#1E2C28',
  accent: '#2ECC71',
  royal: '#8E54E9',
  mutedBorder: '#3B544B',
  gold: '#F5C542',
  silver: '#CBD5E1',
  bronze: '#D9824A',
  track: '#25352F',
  border: '#2A3E37',
};

function hexToRgbaInt(hex, alpha = 255) {
  const clean = String(hex || THEME.bg).replace('#', '');
  const rgb = parseInt(clean.length === 6 ? clean : '111816', 16);
  const a = Math.max(0, Math.min(255, alpha));
  return (((rgb << 8) >>> 0) + a) >>> 0;
}

function toSafeAscii(input, fallback = 'Member') {
  const raw = String(input ?? '');
  const cleaned = raw.replace(/[^\x20-\x7E]/g, '').trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function getCleanDisplayName(displayName, username) {
  const safeUser = toSafeAscii(username, 'Member');
  if (!displayName) return safeUser;
  const cleanedDisplay = toSafeAscii(displayName, '');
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

function makeCircularImage(img, size) {
  const circle = img.clone().resize({ w: size, h: size });
  const radius = size / 2;
  const cx = radius - 0.5;
  const cy = radius - 0.5;

  circle.scan(0, 0, size, size, function (x, y, idx) {
    const dx = x - cx;
    const dy = y - cy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > radius) {
      this.bitmap.data[idx + 3] = 0;
    } else if (dist > radius - 1.5) {
      const aa = Math.max(0, Math.min(1, radius - dist));
      this.bitmap.data[idx + 3] = Math.round(this.bitmap.data[idx + 3] * aa);
    }
  });

  return circle;
}

function drawRing(card, cx, cy, outerRadius, innerRadius, colorHex) {
  const rgba = hexToRgbaInt(colorHex);
  const minX = Math.max(0, Math.floor(cx - outerRadius - 2));
  const maxX = Math.min(card.bitmap.width - 1, Math.ceil(cx + outerRadius + 2));
  const minY = Math.max(0, Math.floor(cy - outerRadius - 2));
  const maxY = Math.min(card.bitmap.height - 1, Math.ceil(cy + outerRadius + 2));

  card.scan(minX, minY, maxX - minX + 1, maxY - minY + 1, function (x, y, idx) {
    const dx = x - cx;
    const dy = y - cy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist <= outerRadius && dist >= innerRadius) {
      this.bitmap.data[idx] = (rgba >>> 24) & 0xff;
      this.bitmap.data[idx + 1] = (rgba >>> 16) & 0xff;
      this.bitmap.data[idx + 2] = (rgba >>> 8) & 0xff;
      this.bitmap.data[idx + 3] = rgba & 0xff;
    }
  });
}

function drawPanelFrame(card, x, y, w, h, fillHex, borderHex) {
  const panel = new Jimp({ width: w, height: h, color: hexToRgbaInt(fillHex) });
  card.composite(panel, x, y);

  const b = hexToRgbaInt(borderHex);
  const top = new Jimp({ width: w, height: 2, color: b });
  const bottom = new Jimp({ width: w, height: 2, color: b });
  const left = new Jimp({ width: 2, height: h, color: b });
  const right = new Jimp({ width: 2, height: h, color: b });

  card.composite(top, x, y);
  card.composite(bottom, x, y + h - 2);
  card.composite(left, x, y);
  card.composite(right, x + w - 2, y);
}

function drawProgressBar(card, x, y, w, h, pct, fillHex) {
  card.composite(new Jimp({ width: w, height: h, color: hexToRgbaInt(THEME.track) }), x, y);
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  if (clamped > 0) {
    const rawW = Math.round((clamped / 100) * w);
    const fillW = Math.max(8, Math.min(w, rawW));
    card.composite(new Jimp({ width: fillW, height: h, color: hexToRgbaInt(fillHex) }), x, y);
  }
}

// Fonts are parsed once and reused (loading them on every card was part of the slowness).
let fontsPromise = null;
function getFonts() {
  if (!fontsPromise) {
    fontsPromise = Promise.all([loadFont(SANS_32_WHITE), loadFont(SANS_16_WHITE)])
      .then(([title, body]) => ({ title, body }))
      .catch((err) => {
        fontsPromise = null; // allow a retry next time
        throw err;
      });
  }
  return fontsPromise;
}

// Processed (circular) avatars, keyed by URL. Discord avatar URLs contain the avatar hash,
// so a changed avatar automatically gets a new key.
const AVATAR_CACHE_MAX = 300;
const avatarCache = new Map();

async function fetchAvatarJimp(user, size = 128, timeoutMs = 3000) {
  try {
    // Ask Discord for the smallest valid size that still looks sharp.
    const requestSize = [32, 64, 128, 256, 512].find((s) => s >= size) || 256;
    const url =
      typeof user?.displayAvatarURL === 'function'
        ? user.displayAvatarURL({ extension: 'png', size: requestSize, forceStatic: true })
        : user?.avatarUrl || null;
    if (!url) return null;

    const cacheKey = `${url}|${size}`;
    const cached = avatarCache.get(cacheKey);
    if (cached) return cached;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, { signal: controller.signal }).finally(() => clearTimeout(timer));
    if (!res.ok) return null;

    const buf = Buffer.from(await res.arrayBuffer());
    const avatar = await Jimp.fromBuffer(buf);
    const circle = makeCircularImage(avatar, size);

    if (avatarCache.size >= AVATAR_CACHE_MAX) {
      avatarCache.delete(avatarCache.keys().next().value);
    }
    avatarCache.set(cacheKey, circle);
    return circle;
  } catch (err) {
    logger.debug(`Could not fetch avatar for ${user?.id}:`, err?.message || err);
    return null;
  }
}

function centeredX(font, text, boxX, boxW) {
  try {
    return boxX + Math.max(4, Math.round((boxW - measureText(font, text)) / 2));
  } catch {
    return boxX + 20;
  }
}

export async function generateRankCardAttachment({ user, displayName, level, xp, xpNeeded, totalXp, rank }) {
  try {
    const width = 820;
    const height = 240;
    const card = new Jimp({ width, height, color: hexToRgbaInt(THEME.bg) });

    drawPanelFrame(card, 12, 12, width - 24, height - 24, THEME.panel, THEME.border);

    const emeraldBar = new Jimp({ width: 420, height: 4, color: hexToRgbaInt(THEME.accent) });
    const royalBar = new Jimp({ width: width - 24 - 420, height: 4, color: hexToRgbaInt(THEME.royal) });
    card.composite(emeraldBar, 12, 12);
    card.composite(royalBar, 432, 12);

    const avatarSize = 132;
    const avatarX = 40;
    const avatarY = Math.round((height - avatarSize) / 2);
    const avatar = await fetchAvatarJimp(user, avatarSize);
    if (avatar) {
      drawRing(card, avatarX + avatarSize / 2, avatarY + avatarSize / 2, avatarSize / 2 + 5, avatarSize / 2 + 1, THEME.accent);
      card.composite(avatar, avatarX, avatarY);
    }

    const { title: titleFont, body: bodyFont } = await getFonts();

    const safeName = getCleanDisplayName(displayName, user?.username).slice(0, 22);
    const safeUsername = toSafeAscii(user?.username, 'member');
    const safeNeeded = Math.max(1, Number(xpNeeded) || 100);
    const pct = Math.max(0, Math.min(100, Math.floor(((Number(xp) || 0) / safeNeeded) * 100)));

    card.print({ font: titleFont, x: 204, y: 38, text: safeName });
    card.print({ font: bodyFont, x: 204, y: 78, text: `@${safeUsername}` });
    card.print({
      font: bodyFont,
      x: 204,
      y: 110,
      text: `Level ${level ?? 0}  |  ${formatCompact(xp)} / ${formatCompact(safeNeeded)} XP  |  Total ${formatCompact(totalXp)}`
    });

    drawProgressBar(card, 204, 148, 410, 20, pct, THEME.accent);
    card.print({ font: bodyFont, x: 204, y: 178, text: `Progress: ${pct}%` });

    // The rank box is ALWAYS drawn.
    const rankNum = Math.floor(Number(rank));
    const boxW = 136;
    const boxH = 92;
    const boxX = width - boxW - 32;
    const boxY = 72;
    const rankColor =
      rankNum === 1 ? THEME.gold : rankNum === 2 ? THEME.silver : rankNum === 3 ? THEME.bronze : THEME.royal;

    drawPanelFrame(card, boxX, boxY, boxW, boxH, THEME.panelAlt, rankColor);
    card.print({ font: bodyFont, x: centeredX(bodyFont, 'RANK', boxX, boxW), y: boxY + 12, text: 'RANK' });
    const rankLabel = rankNum > 0 ? `#${rankNum.toLocaleString('en-US')}` : '#?';
    card.print({ font: titleFont, x: centeredX(titleFont, rankLabel, boxX, boxW), y: boxY + 38, text: rankLabel });

    const buffer = await card.getBuffer(JimpMime.png);
    return new AttachmentBuilder(buffer, { name: 'rank-card.png' });
  } catch (err) {
    logger.warn('Rank card generation failed, falling back to embed:', err.message);
    return null;
  }
}

export async function generateLevelUpCardAttachment({ user, displayName, oldLevel, newLevel }) {
  try {
    const width = 780;
    const height = 210;
    const card = new Jimp({ width, height, color: hexToRgbaInt(THEME.bg) });

    drawPanelFrame(card, 12, 12, width - 24, height - 24, THEME.panel, THEME.border);

    const emeraldBar = new Jimp({ width: 390, height: 4, color: hexToRgbaInt(THEME.accent) });
    const royalBar = new Jimp({ width: width - 24 - 390, height: 4, color: hexToRgbaInt(THEME.royal) });
    card.composite(emeraldBar, 12, 12);
    card.composite(royalBar, 402, 12);

    const avatarSize = 120;
    const avatarX = 40;
    const avatarY = Math.round((height - avatarSize) / 2);
    const avatar = await fetchAvatarJimp(user, avatarSize);
    if (avatar) {
      drawRing(card, avatarX + avatarSize / 2, avatarY + avatarSize / 2, avatarSize / 2 + 5, avatarSize / 2 + 1, THEME.accent);
      card.composite(avatar, avatarX, avatarY);
    }

    const { title: titleFont, body: bodyFont } = await getFonts();

    const startLvl = typeof oldLevel === 'number' ? oldLevel : Math.max(0, (Number(newLevel) || 1) - 1);
    const endLvl = typeof newLevel === 'number' ? newLevel : 1;
    const safeName = getCleanDisplayName(displayName, user?.username).slice(0, 24);

    card.print({ font: titleFont, x: 192, y: 40, text: 'Level-up!' });
    card.print({ font: titleFont, x: 192, y: 88, text: `${startLvl} -> ${endLvl}` });
    card.print({
      font: bodyFont,
      x: 192,
      y: 144,
      text: `${safeName}  |  Lounge Staff`
    });

    const boxW = 136;
    const boxH = 76;
    const boxX = width - boxW - 32;
    const boxY = 66;
    drawPanelFrame(card, boxX, boxY, boxW, boxH, THEME.panelAlt, THEME.gold);
    card.print({ font: bodyFont, x: boxX + 34, y: boxY + 12, text: 'NEW LVL' });
    card.print({ font: titleFont, x: boxX + 42, y: boxY + 36, text: `${endLvl}` });

    const buffer = await card.getBuffer(JimpMime.png);
    return new AttachmentBuilder(buffer, { name: 'level-up.png' });
  } catch (err) {
    logger.warn('Level-up card generation failed, falling back to text:', err.message);
    return null;
  }
}

/**
 * entries: [{ rank, user, displayName, level, ... }]
 * Each row's right-hand text / bar is either:
 *   - explicit:  primary, secondary (two text lines) and barPct (0-100), or
 *   - legacy:    xp + xpNeeded (what the weekly/monthly highlight posts use).
 * `title` replaces the default "<guildName> - Leaderboard" heading; `fileName` names the PNG.
 */
export async function generateLeaderboardCardAttachment({ guildName, title, subtitle = 'Top Members by XP', entries, fileName = 'leaderboard.png' }) {
  try {
    const rows = Array.isArray(entries) ? entries.slice(0, 10) : [];
    const rowHeight = 68;
    const rowGap = 8;
    const headerHeight = 86;
    const padding = 20;
    const width = 880;
    const height = headerHeight + padding * 2 + Math.max(1, rows.length) * (rowHeight + rowGap);

    const card = new Jimp({ width, height, color: hexToRgbaInt(THEME.bg) });
    drawPanelFrame(card, 10, 10, width - 20, height - 20, THEME.panel, THEME.border);

    const topBar = new Jimp({ width: width - 20, height: 4, color: hexToRgbaInt(THEME.accent) });
    card.composite(topBar, 10, 10);

    const { title: titleFont, body: bodyFont } = await getFonts();

    const safeGuild = toSafeAscii(guildName, 'Lounge Server').slice(0, 32);
    const safeSub = toSafeAscii(subtitle, 'Top Members by XP').slice(0, 60);
    const heading = title ? toSafeAscii(title, 'Leaderboard').slice(0, 40) : `${safeGuild} - Leaderboard`;
    card.print({ font: titleFont, x: 28, y: 24, text: heading });
    card.print({ font: bodyFont, x: 28, y: 64, text: safeSub });

    const avatarSize = 44;
    const avatars = await Promise.all(
      rows.map((entry) => fetchAvatarJimp(entry.user, avatarSize, 1200))
    );

    for (let i = 0; i < rows.length; i++) {
      const entry = rows[i];
      const rankNum = entry.rank || i + 1;
      const y = headerHeight + padding + i * (rowHeight + rowGap);

      const badgeColor =
        rankNum === 1 ? THEME.gold : rankNum === 2 ? THEME.silver : rankNum === 3 ? THEME.bronze : THEME.mutedBorder;
      const barFillColor =
        rankNum === 1 ? THEME.gold : rankNum === 2 ? THEME.silver : rankNum === 3 ? THEME.bronze : THEME.accent;

      drawPanelFrame(card, 24, y, width - 48, rowHeight, THEME.panelAlt, badgeColor);

      const rankTag = `#${rankNum}`;
      card.print({ font: bodyFont, x: 38, y: y + 25, text: rankTag });

      const avatarX = 84;
      const avatarY = y + Math.round((rowHeight - avatarSize) / 2);
      const avatar = avatars[i];
      if (avatar) {
        drawRing(card, avatarX + avatarSize / 2, avatarY + avatarSize / 2, avatarSize / 2 + 3, avatarSize / 2 + 1, badgeColor);
        card.composite(avatar, avatarX, avatarY);
      } else {
        drawPanelFrame(card, avatarX, avatarY, avatarSize, avatarSize, THEME.panel, badgeColor);
        card.print({ font: bodyFont, x: avatarX + 12, y: avatarY + 14, text: rankTag });
      }

      const nameText = getCleanDisplayName(entry.displayName, entry.user?.username).slice(0, 20);
      const handleText = `@${toSafeAscii(entry.user?.username, 'member').slice(0, 18)}`;
      card.print({ font: bodyFont, x: 144, y: y + 14, text: nameText });
      card.print({ font: bodyFont, x: 144, y: y + 38, text: handleText });

      let barPct;
      let primaryText;
      let secondaryText;
      if (entry.secondary !== undefined) {
        barPct = Number(entry.barPct) || 0;
        primaryText = entry.primary ?? `LVL ${entry.level ?? 0}`;
        secondaryText = entry.secondary;
      } else {
        const needed = Math.max(1, Number(entry.xpNeeded) || 100);
        barPct = Math.max(0, Math.min(100, Math.floor(((Number(entry.xp) || 0) / needed) * 100)));
        primaryText = `LVL ${entry.level ?? 0}`;
        secondaryText = `${formatCompact(entry.xp)} / ${formatCompact(needed)} XP (${barPct}%)`;
      }
      drawProgressBar(card, 420, y + 25, 185, 16, barPct, barFillColor);

      card.print({ font: bodyFont, x: 622, y: y + 14, text: toSafeAscii(primaryText, '') });
      card.print({ font: bodyFont, x: 622, y: y + 38, text: toSafeAscii(secondaryText, '') });
    }

    if (rows.length === 0) {
      card.print({ font: bodyFont, x: 28, y: headerHeight + padding + 20, text: 'Nobody has earned XP in this period yet.' });
    }

    const buffer = await card.getBuffer(JimpMime.png);
    return new AttachmentBuilder(buffer, { name: fileName });
  } catch (err) {
    logger.warn('Leaderboard card generation failed, falling back to embed:', err.message);
    return null;
  }
}
