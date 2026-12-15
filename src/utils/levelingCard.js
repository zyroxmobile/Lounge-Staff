import { Jimp, JimpMime, loadFont } from 'jimp';
import { SANS_32_WHITE, SANS_16_WHITE } from 'jimp/fonts';
import { AttachmentBuilder } from 'discord.js';
import { logger } from './logger.js';

const THEME = {
  bg: '#111816',
  panel: '#182320',
  panelAlt: '#1E2C28',
  accent: '#2ECC71',
  royal: '#8E54E9',
  gold: '#F5C542',
  silver: '#CBD5E1',
  bronze: '#D9824A',
  track: '#273832',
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

async function fetchAvatarJimp(user, size = 128) {
  try {
    if (!user?.displayAvatarURL) return null;
    const url = user.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true });
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const avatar = await Jimp.fromBuffer(buf);
    return makeCircularImage(avatar, size);
  } catch (err) {
    logger.debug(`Could not fetch avatar for ${user?.id}:`, err.message);
    return null;
  }
}

export async function generateRankCardAttachment({ user, displayName, level, xp, xpNeeded, totalXp, rank }) {
  try {
    const width = 820;
    const height = 240;
    const card = new Jimp({ width, height, color: hexToRgbaInt(THEME.bg) });

    drawPanelFrame(card, 12, 12, width - 24, height - 24, THEME.panel, THEME.border);

    // Slim royal + emerald top accent line (no heavy solid side block)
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

    const titleFont = await loadFont(SANS_32_WHITE);
    const bodyFont = await loadFont(SANS_16_WHITE);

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
      text: `Level ${level ?? 0}   |   XP: ${formatCompact(xp)} / ${formatCompact(safeNeeded)}   |   Total: ${formatCompact(totalXp)}`
    });

    const barX = 204;
    const barY = 148;
    const barW = 420;
    const barH = 20;

    card.composite(new Jimp({ width: barW, height: barH, color: hexToRgbaInt(THEME.track) }), barX, barY);
    const fillW = Math.max(0, Math.round((pct / 100) * barW));
    if (fillW > 0) {
      card.composite(new Jimp({ width: fillW, height: barH, color: hexToRgbaInt(THEME.accent) }), barX, barY);
    }

    card.print({ font: bodyFont, x: barX, y: 178, text: `Progress: ${pct}%` });

    if (rank && rank > 0) {
      const rankColor = rank === 1 ? THEME.gold : rank === 2 ? THEME.silver : rank === 3 ? THEME.bronze : THEME.royal;
      drawPanelFrame(card, width - 156, 72, 124, 92, THEME.panelAlt, rankColor);
      card.print({ font: bodyFont, x: width - 122, y: 84, text: 'RANK' });
      card.print({ font: titleFont, x: width - 134, y: 112, text: `#${rank}` });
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

    const titleFont = await loadFont(SANS_32_WHITE);
    const bodyFont = await loadFont(SANS_16_WHITE);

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

    drawPanelFrame(card, width - 168, 66, 136, 76, THEME.panelAlt, THEME.gold);
    card.print({ font: bodyFont, x: width - 144, y: 78, text: 'NEW LVL' });
    card.print({ font: titleFont, x: width - 134, y: 102, text: `${endLvl}` });

    const buffer = await card.getBuffer(JimpMime.png);
    return new AttachmentBuilder(buffer, { name: 'level-up.png' });
  } catch (err) {
    logger.warn('Level-up card generation failed, falling back to text:', err.message);
    return null;
  }
}

export async function generateLeaderboardCardAttachment({ guildName, entries }) {
  try {
    const rows = Array.isArray(entries) ? entries.slice(0, 10) : [];
    const rowHeight = 66;
    const rowGap = 8;
    const headerHeight = 84;
    const padding = 20;
    const width = 860;
    const height = headerHeight + padding * 2 + rows.length * (rowHeight + rowGap);

    const card = new Jimp({ width, height, color: hexToRgbaInt(THEME.bg) });
    drawPanelFrame(card, 10, 10, width - 20, height - 20, THEME.panel, THEME.border);

    const topBar = new Jimp({ width: width - 20, height: 4, color: hexToRgbaInt(THEME.accent) });
    card.composite(topBar, 10, 10);

    const titleFont = await loadFont(SANS_32_WHITE);
    const bodyFont = await loadFont(SANS_16_WHITE);

    const safeGuild = toSafeAscii(guildName, 'Lounge Server').slice(0, 28);
    card.print({ font: titleFont, x: 28, y: 26, text: `${safeGuild} - Leaderboard` });
    card.print({ font: bodyFont, x: 28, y: 64, text: 'Top Members by Level & XP' });

    for (let i = 0; i < rows.length; i++) {
      const entry = rows[i];
      const rankNum = entry.rank || i + 1;
      const y = headerHeight + padding + i * (rowHeight + rowGap);

      const badgeColor =
        rankNum === 1 ? THEME.gold : rankNum === 2 ? THEME.silver : rankNum === 3 ? THEME.bronze : THEME.border;

      drawPanelFrame(card, 24, y, width - 48, rowHeight, THEME.panelAlt, badgeColor);

      const rankTag = rankNum === 1 ? '#1' : rankNum === 2 ? '#2' : rankNum === 3 ? '#3' : `#${rankNum}`;
      card.print({ font: bodyFont, x: 38, y: y + 24, text: rankTag });

      const avatarSize = 44;
      const avatarX = 82;
      const avatarY = y + Math.round((rowHeight - avatarSize) / 2);
      const avatar = await fetchAvatarJimp(entry.user, avatarSize);
      if (avatar) {
        drawRing(card, avatarX + avatarSize / 2, avatarY + avatarSize / 2, avatarSize / 2 + 3, avatarSize / 2 + 1, badgeColor);
        card.composite(avatar, avatarX, avatarY);
      }

      const nameText = getCleanDisplayName(entry.displayName, entry.user?.username).slice(0, 20);
      const handleText = `@${toSafeAscii(entry.user?.username, 'member').slice(0, 18)}`;
      card.print({ font: bodyFont, x: 142, y: y + 14, text: nameText });
      card.print({ font: bodyFont, x: 142, y: y + 38, text: handleText });

      const needed = Math.max(1, Number(entry.xpNeeded) || 100);
      const pct = Math.max(0, Math.min(100, Math.floor(((Number(entry.xp) || 0) / needed) * 100)));
      const barX = 420;
      const barY = y + 25;
      const barW = 190;
      const barH = 14;

      card.composite(new Jimp({ width: barW, height: barH, color: hexToRgbaInt(THEME.track) }), barX, barY);
      const fillW = Math.max(0, Math.round((pct / 100) * barW));
      if (fillW > 0) {
        card.composite(new Jimp({ width: fillW, height: barH, color: badgeColor }), barX, barY);
      }

      card.print({
        font: bodyFont,
        x: 626,
        y: y + 14,
        text: `LVL ${entry.level ?? 0}`
      });
      card.print({
        font: bodyFont,
        x: 626,
        y: y + 38,
        text: `${formatCompact(entry.xp)}/${formatCompact(needed)} XP (${pct}%)`
      });
    }

    const buffer = await card.getBuffer(JimpMime.png);
    return new AttachmentBuilder(buffer, { name: 'leaderboard.png' });
  } catch (err) {
    logger.warn('Leaderboard card generation failed, falling back to embed:', err.message);
    return null;
  }
}
