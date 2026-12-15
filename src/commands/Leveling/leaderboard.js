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
import { getLevelingConfig, getXpForLevel } from '../../services/leveling/leveling.js';
import {
  getLeaderboardRowsFromCache,
  getSortedLeaderboard,
  getWeeklyXpValue,
  getCachedPageCard,
  setCachedPageCard,
} from '../../services/leveling/leaderboardCache.js';
import { generateLeaderboardCardAttachment } from '../../utils/levelingCard.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const EMERALD_COLOR = '#2ECC71';
const PAGE_SIZE = 10;
const MODES = ['level', 'total', 'weekly'];
const SESSION_TTL_MS = 10 * 60 * 1000;

const MODE_LABELS = {
  level: 'Level XP',
  total: 'Overall XP',
  weekly: 'XP Gained This Week',
};

const activeSessions = new Map();
let buttonListenerAttached = false;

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
  const sorted = getSortedLeaderboard(rawLeaderboard, mode);
  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const cacheKey = `${guild.id}:${mode}:${safePage}:${signature}`;

  const hit = getCachedPageCard(cacheKey);
  if (hit) {
    return { payload: hit, page: safePage, totalPages };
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
    const fileName = cardAttachment.name || 'leaderboard-card.png';
    cardAttachment.setName(fileName);

    const embed = new EmbedBuilder()
      .setColor(EMERALD_COLOR)
      .setTitle(`${guild?.name || 'Server'} Leaderboard`)
      .setDescription(`Page **${safePage + 1}/${totalPages}** (Ranks **${rangeStart}–${rangeEnd}**) • View: **${modeLabel}**`)
      .setImage(`attachment://${fileName}`)
      .setFooter({ text: `Page ${safePage + 1} of ${totalPages}` });

    payload = {
      content: null,
      files: [cardAttachment],
      embeds: [embed],
      components: [row],
    };
  } else {
    const embed = new EmbedBuilder()
      .setTitle(`Level Leaderboard (${rangeStart}–${rangeEnd})`)
      .setColor(EMERALD_COLOR)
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
      .setFooter({ text: `Page ${safePage + 1} of ${totalPages}` });

    payload = { content: null, files: [], embeds: [embed], components: [row] };
  }

  setCachedPageCard(cacheKey, payload);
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
          embeds: [
            new EmbedBuilder()
              .setColor('#e74c3c')
              .setTitle('Restricted Controls')
              .setDescription('Only the person who ran `/leaderboard` can use these controls.'),
          ],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (!btnInt.deferred && !btnInt.replied) {
        await btnInt.deferUpdate();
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

      await btnInt.editReply(payload);
    } catch (err) {
      logger.error('Error handling leaderboard button interaction:', err);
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
            .setTitle('Leveling Disabled')
            .setDescription('The leveling system is currently disabled on this server.'),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const rawLeaderboard = await getLeaderboardRowsFromCache(client, interaction.guildId);
    if (!Array.isArray(rawLeaderboard) || rawLeaderboard.length === 0) {
      throw new TitanBotError(
        'No leaderboard data found',
        ErrorTypes.DATABASE,
        'No level data found yet. Start chatting to gain XP!'
      );
    }

    const signature = rawLeaderboard
      .slice(0, 20)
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
      setTimeout(() => activeSessions.delete(replyMsg.id), SESSION_TTL_MS);
    }

    logger.debug(`Leaderboard displayed for guild ${interaction.guildId}`);
  },
};
