import {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} from 'discord.js';
import { logger } from '../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import { getLeaderboard, getLevelingConfig, getXpForLevel } from '../../services/leveling/leveling.js';
import { generateLeaderboardCardAttachment } from '../../utils/levelingCard.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const PAGE_SIZE = 10;
const MODES = ['level', 'total', 'weekly'];
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 40;

const MODE_LABELS = {
  level: 'Level XP',
  total: 'Overall XP',
  weekly: 'XP Gained This Week',
};

// In-memory caches: guild leaderboard data & rendered page payloads
const guildBoardCache = new Map();
const pagePayloadCache = new Map();
const activeSessions = new Map();
let buttonListenerAttached = false;

function getWeeklyXpValue(entry) {
  return Number(entry?.weeklyXp ?? entry?.weekXp ?? entry?.xpThisWeek ?? 0);
}

function setBoundedCache(map, key, value) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
  map.set(key, value);
}

async function fetchGuildLeaderboardCached(client, guildId) {
  const now = Date.now();
  const existing = guildBoardCache.get(guildId);
  if (existing && now - existing.ts < 30_000 && Array.isArray(existing.rows) && existing.rows.length > 0) {
    return existing.rows;
  }

  for (const args of [
    [client, guildId, 100],
    [client, guildId, 50],
    [client, guildId],
  ]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await getLeaderboard(...args);
        if (Array.isArray(res) && res.length > 0) {
          guildBoardCache.set(guildId, { rows: res, ts: now });
          return res;
        }
      } catch (err) {
        logger.debug('getLeaderboard attempt failed:', err?.message || err);
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }

  if (existing && Array.isArray(existing.rows) && existing.rows.length > 0) {
    return existing.rows;
  }

  return [];
}

function resolveCachedMember(guild, client, userId) {
  const id = String(userId);
  const member = guild?.members?.cache?.get(id) || null;
  const user = member?.user || client?.users?.cache?.get(id) || null;
  return {
    member,
    user: user || {
      id,
      username: `member_${id.slice(-4)}`,
      displayAvatarURL: () => null,
    },
  };
}

async function buildPagePayload({ guild, client, rawLeaderboard, page, modeIndex, signature }) {
  const mode = MODES[modeIndex];
  const sorted = [...rawLeaderboard].sort((a, b) => {
    if (mode === 'total') {
      const diff = Number(b?.totalXp ?? b?.xp ?? 0) - Number(a?.totalXp ?? a?.xp ?? 0);
      if (diff !== 0) return diff;
      return Number(b?.level ?? 0) - Number(a?.level ?? 0);
    }
    if (mode === 'weekly') {
      const diff = getWeeklyXpValue(b) - getWeeklyXpValue(a);
      if (diff !== 0) return diff;
      return Number(b?.totalXp ?? b?.xp ?? 0) - Number(a?.totalXp ?? a?.xp ?? 0);
    }
    const lvlDiff = Number(b?.level ?? 0) - Number(a?.level ?? 0);
    if (lvlDiff !== 0) return lvlDiff;
    const xpDiff = Number(b?.xp ?? 0) - Number(a?.xp ?? 0);
    if (xpDiff !== 0) return xpDiff;
    return Number(b?.totalXp ?? 0) - Number(a?.totalXp ?? 0);
  });

  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const cacheKey = `${guild.id}:${mode}:${safePage}:${signature}`;
  const now = Date.now();

  const cached = pagePayloadCache.get(cacheKey);
  if (cached && now - cached.ts < CACHE_TTL_MS) {
    return { payload: cached.payload, page: safePage, totalPages };
  }

  const start = safePage * PAGE_SIZE;
  const slice = sorted.slice(start, start + PAGE_SIZE);
  const topTotal = Math.max(1, Number(sorted[0]?.totalXp ?? sorted[0]?.xp ?? 1));
  const topWeekly = Math.max(1, getWeeklyXpValue(sorted[0]) || 1);

  const enrichedRows = slice.map((entry, i) => {
    const rankNum = start + i + 1;
    const { member, user } = resolveCachedMember(guild, client, entry.userId);
    const lvl = Number(entry.level ?? 0);
    const curXp = Number(entry.xp ?? 0);
    const totalXp = Number(entry.totalXp ?? curXp);
    const weeklyXp = getWeeklyXpValue(entry);
    const xpForNextLevel = Math.max(1, getXpForLevel(lvl + 1) || 100);

    let barXp = curXp;
    let barNeeded = xpForNextLevel;
    if (mode === 'total') {
      barXp = totalXp;
      barNeeded = topTotal;
    } else if (mode === 'weekly') {
      barXp = weeklyXp;
      barNeeded = topWeekly;
    }

    return {
      rank: rankNum,
      userId: entry.userId,
      user,
      displayName: member?.displayName || user?.globalName || user?.username || null,
      level: lvl,
      xp: barXp,
      xpNeeded: barNeeded,
      rawXp: curXp,
      rawTotalXp: totalXp,
      weeklyXp,
      xpForNextLevel,
    };
  });

  const rangeStart = start + 1;
  const rangeEnd = start + slice.length;
  const modeLabel = MODE_LABELS[mode];
  const nextModeLabel = MODE_LABELS[MODES[(modeIndex + 1) % MODES.length]];

  const cardAttachment = await generateLeaderboardCardAttachment({
    guildName: `${guild?.name || 'Server'} (${rangeStart}-${rangeEnd} • ${modeLabel})`,
    entries: enrichedRows,
  });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('lb_prev')
      .setLabel('Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage <= 0),
    new ButtonBuilder()
      .setCustomId('lb_next')
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage >= totalPages - 1),
    new ButtonBuilder()
      .setCustomId('lb_mode')
      .setLabel(`View: ${nextModeLabel}`)
      .setStyle(ButtonStyle.Primary)
  );

  let payload;
  if (cardAttachment) {
    payload = {
      content: `Page **${safePage + 1}/${totalPages}** (Ranks **${rangeStart}–${rangeEnd}**) • View: **${modeLabel}**`,
      files: [cardAttachment],
      embeds: [],
      components: [row],
    };
  } else {
    const embed = new EmbedBuilder()
      .setTitle(`Level Leaderboard (${rangeStart}–${rangeEnd})`)
      .setColor('#2ecc71')
      .setDescription(
        enrichedRows
          .map((r) => {
            if (mode === 'weekly') {
              return `**#${r.rank}** <@${r.userId}> — **${r.weeklyXp.toLocaleString()}** weekly XP (Lvl ${r.level})`;
            }
            if (mode === 'total') {
              return `**#${r.rank}** <@${r.userId}> — **${r.rawTotalXp.toLocaleString()}** Total XP (Lvl ${r.level})`;
            }
            return `**#${r.rank}** <@${r.userId}> — Level ${r.level} • ${r.rawXp}/${r.xpForNextLevel} XP`;
          })
          .join('\n')
      )
      .setFooter({ text: `Page ${safePage + 1} of ${totalPages} • ${modeLabel}` });

    payload = { content: null, files: [], embeds: [embed], components: [row] };
  }

  setBoundedCache(pagePayloadCache, cacheKey, { payload, ts: now });
  return { payload, page: safePage, totalPages };
}

function ensureLeaderboardButtonListener(client) {
  if (buttonListenerAttached || !client?.on) return;
  buttonListenerAttached = true;

  client.on('interactionCreate', async (btnInt) => {
    if (!btnInt.isButton()) return;
    if (!['lb_prev', 'lb_next', 'lb_mode'].includes(btnInt.customId)) return;

    const session = activeSessions.get(btnInt.message.id);
    if (!session) return;

    try {
      if (btnInt.user.id !== session.ownerId) {
        await btnInt.reply({
          content: 'Only the person who ran `/leaderboard` can use these controls.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (btnInt.customId === 'lb_prev') {
        session.page = Math.max(0, session.page - 1);
      } else if (btnInt.customId === 'lb_next') {
        session.page += 1;
      } else if (btnInt.customId === 'lb_mode') {
        session.modeIndex = (session.modeIndex + 1) % MODES.length;
        session.page = 0;
      }

      const { payload, page } = await buildPagePayload({
        guild: btnInt.guild,
        client,
        rawLeaderboard: session.rawLeaderboard,
        page: session.page,
        modeIndex: session.modeIndex,
        signature: session.signature,
      });
      session.page = page;

      await btnInt.update(payload);
    } catch (err) {
      logger.error('Error handling leaderboard button interaction:', err);
      if (!btnInt.replied && !btnInt.deferred) {
        await btnInt.reply({
          content: 'Could not update the leaderboard page right now.',
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
    }
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription("Shows the server's level leaderboard")
    .setDMPermission(false),
  category: 'Leveling',

  async execute(interaction, config, client) {
    ensureLeaderboardButtonListener(client);
    await InteractionHelper.safeDefer(interaction);

    const levelingConfig = await getLevelingConfig(client, interaction.guildId);
    if (!levelingConfig?.enabled) {
      await InteractionHelper.safeEditReply(interaction, {
        embeds: [
          new EmbedBuilder()
            .setColor('#f1c40f')
            .setDescription('The leveling system is currently disabled on this server.'),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const rawLeaderboard = await fetchGuildLeaderboardCached(client, interaction.guildId);
    if (!Array.isArray(rawLeaderboard) || rawLeaderboard.length === 0) {
      throw new TitanBotError(
        'No leaderboard data found',
        ErrorTypes.DATABASE,
        'No level data found yet. Start chatting to gain XP!'
      );
    }

    const signature = rawLeaderboard
      .slice(0, 15)
      .map((r) => `${r.userId}:${r.level ?? 0}:${r.totalXp ?? r.xp ?? 0}:${getWeeklyXpValue(r)}`)
      .join('|');

    const { payload, page } = await buildPagePayload({
      guild: interaction.guild,
      client,
      rawLeaderboard,
      page: 0,
      modeIndex: 0,
      signature,
    });

    const replyMsg = await InteractionHelper.safeEditReply(interaction, payload);
    if (replyMsg?.id) {
      activeSessions.set(replyMsg.id, {
        ownerId: interaction.user.id,
        rawLeaderboard,
        page,
        modeIndex: 0,
        signature,
      });
      setTimeout(() => activeSessions.delete(replyMsg.id), CACHE_TTL_MS);
    }

    logger.debug(`Leaderboard displayed for guild ${interaction.guildId}`);
  },
};
