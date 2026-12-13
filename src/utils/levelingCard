import { createCanvas, loadImage } from '@napi-rs/canvas';
import { AttachmentBuilder } from 'discord.js';
import { botConfig } from '../config/bot.js';
import { logger } from './logger.js';

const PRIMARY = botConfig.embeds?.colors?.primary || '#6B3FA0';
const SECONDARY = botConfig.embeds?.colors?.secondary || '#1E1B2E';
const ACCENT_LIGHT = '#B57EDC';
const TEXT_WHITE = '#F8FAFC';
const TEXT_MUTED = '#B8B2CC';

function drawRoundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

async function fetchAvatarImage(user) {
  try {
    const url = user.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true });
    const response = await fetch(url);
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    return await loadImage(Buffer.from(arrayBuffer));
  } catch (err) {
    logger.debug(`Failed to load avatar for ${user.id}:`, err.message);
    return null;
  }
}

function drawCircularAvatar(ctx, avatarImg, cx, cy, radius) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 4, 0, Math.PI * 2);
  ctx.fillStyle = PRIMARY;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();

  if (avatarImg) {
    ctx.drawImage(avatarImg, cx - radius, cy - radius, radius * 2, radius * 2);
  } else {
    ctx.fillStyle = '#2B2640';
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  }
  ctx.restore();
}

function formatCompact(num) {
  const n = Number(num) || 0;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
}

export async function generateRankCardAttachment({ user, displayName, level, xp, xpNeeded, totalXp, rank }) {
  try {
    const width = 820;
    const height = 250;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    // Background card
    drawRoundedRect(ctx, 0, 0, width, height, 24);
    ctx.fillStyle = SECONDARY;
    ctx.fill();

    // Right geometric royal accent panel
    ctx.save();
    drawRoundedRect(ctx, 0, 0, width, height, 24);
    ctx.clip();
    ctx.fillStyle = PRIMARY;
    ctx.beginPath();
    ctx.moveTo(width - 230, 0);
    ctx.lineTo(width, 0);
    ctx.lineTo(width, height);
    ctx.lineTo(width - 140, height);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = ACCENT_LIGHT;
    ctx.lineWidth = 3;
    drawRoundedRect(ctx, 2, 2, width - 4, height - 4, 22);
    ctx.stroke();
    ctx.restore();

    // Avatar
    const avatarImg = await fetchAvatarImage(user);
    drawCircularAvatar(ctx, avatarImg, 122, 125, 76);

    // Username & handle
    ctx.fillStyle = TEXT_WHITE;
    ctx.font = 'bold 34px sans-serif';
    const cleanName = (displayName || user.username || 'Member').slice(0, 22);
    ctx.fillText(cleanName, 226, 76);

    ctx.fillStyle = TEXT_MUTED;
    ctx.font = '20px sans-serif';
    ctx.fillText(`@${user.username}`, 226, 108);

    // Stats row
    const safeNeeded = Math.max(1, xpNeeded || 100);
    const pct = Math.max(0, Math.min(100, Math.floor(((xp || 0) / safeNeeded) * 100)));

    ctx.fillStyle = ACCENT_LIGHT;
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText(`Level: ${level}`, 226, 152);

    ctx.fillStyle = TEXT_WHITE;
    ctx.fillText(`XP: ${formatCompact(xp)} / ${formatCompact(safeNeeded)}`, 365, 152);

    if (rank && rank > 0) {
      ctx.fillStyle = TEXT_WHITE;
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText(`Rank #${rank}`, width - 150, 56);
    }

    // Progress bar
    const barX = 226;
    const barY = 178;
    const barW = 480;
    const barH = 24;

    drawRoundedRect(ctx, barX, barY, barW, barH, 12);
    ctx.fillStyle = '#332D4B';
    ctx.fill();

    const fillW = Math.max(0, Math.round((pct / 100) * barW));
    if (fillW > 0) {
      drawRoundedRect(ctx, barX, barY, fillW, barH, 12);
      ctx.fillStyle = PRIMARY;
      ctx.fill();
    }

    ctx.fillStyle = TEXT_MUTED;
    ctx.font = '16px sans-serif';
    ctx.fillText(`${pct}% to Level ${(level || 0) + 1} • Total XP: ${formatCompact(totalXp)}`, barX, barY + 46);

    const buffer = await canvas.encode('png');
    return new AttachmentBuilder(buffer, { name: 'rank-card.png' });
  } catch (err) {
    logger.warn('Rank card canvas generation failed, falling back to embed:', err.message);
    return null;
  }
}

export async function generateLevelUpCardAttachment({ user, displayName, oldLevel, newLevel }) {
  try {
    const width = 760;
    const height = 220;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    drawRoundedRect(ctx, 0, 0, width, height, 24);
    ctx.fillStyle = SECONDARY;
    ctx.fill();

    ctx.save();
    drawRoundedRect(ctx, 0, 0, width, height, 24);
    ctx.clip();
    ctx.fillStyle = PRIMARY;
    ctx.beginPath();
    ctx.moveTo(width - 190, 0);
    ctx.lineTo(width, 0);
    ctx.lineTo(width, height);
    ctx.lineTo(width - 110, height);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = ACCENT_LIGHT;
    ctx.lineWidth = 3;
    drawRoundedRect(ctx, 2, 2, width - 4, height - 4, 22);
    ctx.stroke();
    ctx.restore();

    const avatarImg = await fetchAvatarImage(user);
    drawCircularAvatar(ctx, avatarImg, 112, 110, 68);

    ctx.fillStyle = TEXT_WHITE;
    ctx.font = 'bold 42px sans-serif';
    ctx.fillText('Level-up!', 210, 88);

    const startLvl = typeof oldLevel === 'number' ? oldLevel : Math.max(0, (newLevel || 1) - 1);
    const endLvl = typeof newLevel === 'number' ? newLevel : 1;

    ctx.fillStyle = ACCENT_LIGHT;
    ctx.font = 'bold 48px sans-serif';
    ctx.fillText(`${startLvl} ➔ ${endLvl}`, 210, 148);

    ctx.fillStyle = TEXT_MUTED;
    ctx.font = '20px sans-serif';
    ctx.fillText(`${displayName || user.username} • Celestial Lounge`, 210, 186);

    const buffer = await canvas.encode('png');
    return new AttachmentBuilder(buffer, { name: 'level-up.png' });
  } catch (err) {
    logger.warn('Level-up card canvas generation failed, falling back to text:', err.message);
    return null;
  }
}
