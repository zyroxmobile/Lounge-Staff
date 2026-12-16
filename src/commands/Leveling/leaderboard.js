import {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} from 'discord.js';
import { logger } from '../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import { getLevelingConfig, getXpForLevel } from '../../services/leveling/leveling.js';
import {
  getLeaderboardRowsFromCache,
  getSortedLeaderboard,
  getWeeklyXpValue,
  getMonthlyXpValue,
  getCachedPageCard,
  setCachedPageCard,
} from '../../services/leveling/leaderboardCache.js';
import { generateLeaderboardCardAttachment } from '../../utils/levelingCard.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const EMERALD_COLOR = '#2ECC71';
const PAGE_SIZE = 10;
const MODES = ['total', 'weekly', 'monthly'];
const SESSION_TTL_MS = 30 * 60 * 1000;
const CARD_TIMEOUT_MS = 900;

const MODE_META = {
  total: {
    label: 'Overall XP',
    subtitle: 'Top Members by Overall XP',
    description: 'All-time XP earned in the server',
  },
  weekly: {
    label: 'XP This Week',
    subtitle: 'Top Members by Weekly XP',
    description: 'Most XP gained this week',
  },
  monthly: {
    label: 'XP This Month',
    subtitle: 'Top Members by Monthly XP',
    description: 'Most XP gained this month',
  },
};

const activeSessions = new Map();
let listenerAttached = false;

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

function getModeMetricValue(entry, mode) {
  if (mode === 'weekly') return getWeeklyXpValue(entry);
  if (mode === 'monthly') return getMonthlyXpValue(entry);
  return Number(entry?.totalXp ?? entry?.xp ?? 0);
}

function buildComponents(safePage, totalPages, currentMode) {
  const modeMenu = new StringSelectMenuBuilder()
    .setCustomId('lb_mode_select')
    .setPlaceholder(`View: ${MODE_META[currentMode].label}`)
    .addOptions(
      MODES.map((m) => ({
        label: MODE_META[m].label,
        description: MODE_META[m].description,
        value: m,
        default: m === currentMode,
      }))
    );

  const buttonRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('lb_prev')
      .setLabel('Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage <= 0),
    new ButtonBuilder()
      .setCustomId('lb_jump')
      .setLabel(`Page ${safePage + 1}/${totalPages}`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(totalPages <= 1),
    new ButtonBuilder()
      .setCustomId('lb_next')
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage >= totalPages - 1)
  );

  return [new ActionRowBuilder().addComponents(modeMenu), buttonRow];
}

function buildTextEmbed(guild, validMode, sorted, enrichedRows, safePage, totalPages, rangeStart, rangeEnd) {
  const meta = MODE_META[validMode];
  const lines = enrichedRows.map((r) => {
    if (validMode === 'weekly') {
      return `**#${r.rank}** <@${r.userId}> — **${r.weeklyXp.toLocaleString()}** weekly XP (Lvl ${r.level})`;
    }
    if (validMode === 'monthly') {
      return `**#${r.rank}** <@${r.userId}> — **${r.monthlyXp.toLocaleString()}** monthly XP (Lvl ${r.level})`;
    }
    return `**#${r.rank}** <@${r.userId}> — **${r.rawTotalXp.toLocaleString()}** XP (Lvl ${r.level})`;
  });

  return new EmbedBuilder()
    .setColor(EMERALD_COLOR)
    .setTitle(`${guild?.name || 'Server'} — ${meta.label}`)
    .setDescription(lines.join('\n') || 'No entries on this page.')
    .setFooter({ text: `Page ${safePage + 1} of ${totalPages} • Ranks ${rangeStart}–${rangeEnd} of ${sorted.length}` });
}

async function buildPagePayload({ guild, client, rawLeaderboard, page, mode }) {
  const validMode = MODE_META[mode] ? mode : 'total';
  const sorted = getSortedLeaderboard(rawLeaderboard, validMode);
  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));

  const cacheKey = `${guild.id}:${validMode}:${safePage}:${sorted.length}`;
  const hit = getCachedPageCard(cacheKey);
  if (hit) {
    return { payload: hit, page: safePage, totalPages };
  }

  const start = safePage * PAGE_SIZE;
  const slice = sorted.slice(start, start + PAGE_SIZE);
  const topMetric = Math.max(1, getModeMetricValue(sorted[0], validMode));

  const enrichedRows = slice.map((entry, i) => {
    const rankNum = start + i + 1;
    const { member, user } = resolveCachedMember(guild, client, entry.userId);
    const lvl = Number(entry.level ?? 0);
    const curXp = Number(entry.xp ?? 0);
    const totalXp = Number(entry.totalXp ?? curXp);
    const weeklyXp = getWeeklyXpValue(entry);
    const monthlyXp = getMonthlyXpValue(entry);
    const xpForNextLevel = Math.max(1, getXpForLevel(lvl + 1) || 100);
    const metricVal = getModeMetricValue(entry, validMode);

    return {
      rank: rankNum,
      userId: entry.userId,
      user,
      displayName: member?.displayName || user?.globalName || user?.username || null,
      level: lvl,
      xp: metricVal,
      xpNeeded: topMetric,
      rawXp: curXp,
      rawTotalXp: totalXp,
      weeklyXp,
      monthlyXp,
      xpForNextLevel,
    };
  });

  const rangeStart = start + 1;
  const rangeEnd = start + slice.length;
  const meta = MODE_META[validMode];
  const components = buildComponents(safePage, totalPages, validMode);

  let cardAttachment = null;
  try {
    cardAttachment = await Promise.race([
      generateLeaderboardCardAttachment({
        guildName: `${guild?.name || 'Server'} (${rangeStart}-${rangeEnd})`,
        entries: enrichedRows,
      }),
      new Promise((resolve) => setTimeout(() => resolve(null), CARD_TIMEOUT_MS)),
    ]);
  } catch (err) {
    logger.debug('Leaderboard card race skipped/failed:', err?.message || err);
    cardAttachment = null;
  }

  let payload;
  if (cardAttachment) {
    const fileName = `leaderboard-${validMode}-p${safePage + 1}.png`;
    cardAttachment.setName(fileName);

    const embed = new EmbedBuilder()
      .setColor(EMERALD_COLOR)
      .setTitle(`${guild?.name || 'Server'} — ${meta.label}`)
      .setDescription(
        `${meta.subtitle} • Ranks **${rangeStart}–${rangeEnd}** of **${sorted.length}**`
      )
      .setImage(`attachment://${fileName}`)
      .setFooter({ text: `Page ${safePage + 1} of ${totalPages} • Use menu for views or button to jump` });

    payload = {
      content: null,
      files: [cardAttachment],
      embeds: [embed],
      components,
    };
  } else {
    payload = {
      content: null,
      files: [],
      embeds: [
        buildTextEmbed(guild, validMode, sorted, enrichedRows, safePage, totalPages, rangeStart, rangeEnd),
      ],
      components,
    };
  }

  setCachedPageCard(cacheKey, payload);
  return { payload, page: safePage, totalPages };
}

async function openJumpModal(interaction, messageId, totalPages) {
  const modal = new ModalBuilder()
    .setCustomId(`lb_jump_modal:${messageId}`)
    .setTitle('Jump to Leaderboard Page');

  const input = new TextInputBuilder()
    .setCustomId('lb_jump_page_input')
    .setLabel(`Page number (1 - ${totalPages})`)
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('1')
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(5);

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  await interaction.showModal(modal);
}

async function safeAckUpdate(int) {
  if (!int.deferred && !int.replied) {
    await int.deferUpdate().catch(() => {});
  }
}

async function safeUpdateMessage(int, payload) {
  if (int.deferred) {
    await int.editReply(payload).catch(async () => {
      if (int.message?.edit) {
        await int.message.edit(payload).catch(() => {});
      }
    });
  } else if (!int.replied) {
    await int.update(payload).catch(() => {});
  } else if (int.message?.edit) {
    await int.message.edit(payload).catch(() => {});
  }
}

function ensureLeaderboardInteractionListener(client) {
  if (listenerAttached || !client?.on) return;
  listenerAttached = true;

  client.on('interactionCreate', async (int) => {
    try {
      // 1. Page jump modal submission
      if (int.isModalSubmit() && int.customId.startsWith('lb_jump_modal:')) {
        const messageId = int.customId.split(':')[1];
        const session = activeSessions.get(messageId);
        if (!session) {
          await int.reply({
            content: 'This leaderboard session expired. Run `/leaderboard` again.',
            flags: MessageFlags.Ephemeral,
          }).catch(() => {});
          return;
        }
        if (int.user.id !== session.ownerId) {
          await int.reply({
            content: 'Only the person who ran `/leaderboard` can use these controls.',
            flags: MessageFlags.Ephemeral,
          }).catch(() => {});
          return;
        }

        const rawVal = int.fields.getTextInputValue('lb_jump_page_input').trim();
        const targetPageNum = Number.parseInt(rawVal, 10);
        const totalPages = Math.max(1, Math.ceil(session.rawLeaderboard.length / PAGE_SIZE));

        if (!Number.isInteger(targetPageNum) || targetPageNum < 1 || targetPageNum > totalPages) {
          await int.reply({
            content: `Please enter a valid page number between **1** and **${totalPages}**.`,
            flags: MessageFlags.Ephemeral,
          }).catch(() => {});
          return;
        }

        await safeAckUpdate(int);
        session.page = targetPageNum - 1;

        const { payload, page } = await buildPagePayload({
          guild: int.guild,
          client,
          rawLeaderboard: session.rawLeaderboard,
          page: session.page,
          mode: session.mode,
        });
        session.page = page;

        const targetMsg = session.message || (await int.channel?.messages?.fetch(messageId).catch(() => null));
        if (targetMsg?.edit) {
          await targetMsg.edit(payload).catch(() => {});
        }
        await safeUpdateMessage(int, payload);
        return;
      }

      // 2. View dropdown menu
      if (int.isStringSelectMenu() && int.customId === 'lb_mode_select') {
        const session = activeSessions.get(int.message.id);
        if (!session) return;

        if (int.user.id !== session.ownerId) {
          await int.reply({
            content: 'Only the person who ran `/leaderboard` can change the view.',
            flags: MessageFlags.Ephemeral,
          }).catch(() => {});
          return;
        }

        await safeAckUpdate(int);
        session.mode = int.values?.[0] || 'total';
        session.page = 0;

        const { payload, page } = await buildPagePayload({
          guild: int.guild,
          client,
          rawLeaderboard: session.rawLeaderboard,
          page: session.page,
          mode: session.mode,
        });
        session.page = page;
        await safeUpdateMessage(int, payload);
        return;
      }

      // 3. Buttons (Prev / Jump / Next)
      if (int.isButton() && ['lb_prev', 'lb_jump', 'lb_next'].includes(int.customId)) {
        const session = activeSessions.get(int.message.id);
        if (!session) return;

        if (int.user.id !== session.ownerId) {
          await int.reply({
            content: 'Only the person who ran `/leaderboard` can use these controls.',
            flags: MessageFlags.Ephemeral,
          }).catch(() => {});
          return;
        }

        const totalPages = Math.max(1, Math.ceil(session.rawLeaderboard.length / PAGE_SIZE));

        if (int.customId === 'lb_jump') {
          await openJumpModal(int, int.message.id, totalPages);
          return;
        }

        await safeAckUpdate(int);

        if (int.customId === 'lb_prev') {
          session.page = Math.max(0, session.page - 1);
        } else if (int.customId === 'lb_next') {
          session.page = Math.min(totalPages - 1, session.page + 1);
        }

        const { payload, page } = await buildPagePayload({
          guild: int.guild,
          client,
          rawLeaderboard: session.rawLeaderboard,
          page: session.page,
          mode: session.mode,
        });
        session.page = page;
        await safeUpdateMessage(int, payload);
      }
    } catch (err) {
      logger.error('Error handling leaderboard interaction:', err);
    }
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription("Shows the server's XP leaderboard with multiple views and pages")
    .setDMPermission(false),
  category: 'Leveling',

  async execute(interaction, config, client) {
    ensureLeaderboardInteractionListener(client);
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

    const { payload, page } = await buildPagePayload({
      guild: interaction.guild,
      client,
      rawLeaderboard,
      page: 0,
      mode: 'total',
    });

    const replyMsg = await InteractionHelper.safeEditReply(interaction, payload);
    const msgId = replyMsg?.id || interaction.message?.id;
    if (msgId) {
      activeSessions.set(msgId, {
        ownerId: interaction.user.id,
        rawLeaderboard,
        page,
        mode: 'total',
        message: replyMsg || null,
      });
      setTimeout(() => activeSessions.delete(msgId), SESSION_TTL_MS);
    }

    logger.debug(`Leaderboard displayed for guild ${interaction.guildId}`);
  },
};
