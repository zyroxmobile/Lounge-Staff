import {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} from 'discord.js';

import { logger } from '../../utils/logger.js';
import {
  TitanBotError,
  ErrorTypes,
} from '../../utils/errorHandler.js';

import {
  getLevelingConfig,
  getXpToNextLevel,
} from '../../services/leveling/leveling.js';

import {
  getWeeklyXpCountdown,
  getMonthlyXpCountdown,
} from '../../services/leveling/xpSystem.js';

import {
  LEADERBOARD_MODES,
  getLeaderboardView,
  getCachedPageCard,
  setCachedPageCard,
} from '../../services/leveling/leaderboardCache.js';

import {
  generateLeaderboardCardAttachment,
} from '../../utils/levelingCard.js';

import {
  InteractionHelper,
} from '../../utils/interactionHelper.js';

const EMERALD_COLOR = '#2ECC71';
const PAGE_SIZE = 10;
const MAX_SELECT_OPTIONS = 25;
const COLLECTOR_TIME_MS = 15 * 60 * 1000;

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
  reactions: {
    label: 'Reactions Received',
    subtitle: 'Top Members by Reactions Received',
    description: 'Most reactions received on their messages',
  },
  voice: {
    label: 'Voice Time',
    subtitle: 'Top Members by Eligible Voice Time',
    description: 'Most time spent active in voice channels',
  },
};

function compact(num) {
  const n = Number(num) || 0;

  if (n >= 1_000_000) {
    return `${(n / 1_000_000)
      .toFixed(1)
      .replace(/\.0$/, '')}M`;
  }

  if (n >= 10_000) {
    return `${(n / 1_000)
      .toFixed(1)
      .replace(/\.0$/, '')}K`;
  }

  return n.toLocaleString('en-US');
}

function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

async function resolveUsers(client, guild, userIds) {
  const result = new Map();
  const missing = [];

  for (const id of userIds) {
    const member = guild.members.cache.get(id);

    if (member) {
      result.set(id, {
        member,
        user: member.user,
      });
    } else {
      missing.push(id);
    }
  }

  if (missing.length > 0) {
    const fetched = await guild.members
      .fetch({
        user: missing,
        time: 4000,
      })
      .catch(() => null);

    for (const id of [...missing]) {
      const member =
        fetched?.get?.(id) ||
        guild.members.cache.get(id);

      if (member) {
        result.set(id, {
          member,
          user: member.user,
        });

        missing.splice(missing.indexOf(id), 1);
      }
    }
  }

  await Promise.all(
    missing.map(async (id) => {
      const user =
        client.users.cache.get(id) ||
        await client.users.fetch(id).catch(() => null);

      result.set(id, {
        member: null,
        user: user || {
          id,
          username: `member_${id.slice(-4)}`,
          displayAvatarURL: () => null,
        },
      });
    })
  );

  return result;
}

function buildComponents(
  page,
  totalPages,
  total,
  mode,
  disabled = false
) {
  const modeMenu = new StringSelectMenuBuilder()
    .setCustomId('lb_mode_select')
    .setPlaceholder(`View: ${MODE_META[mode].label}`)
    .setDisabled(disabled)
    .addOptions(
      LEADERBOARD_MODES.map((m) => ({
        label: MODE_META[m].label,
        description: MODE_META[m].description,
        value: m,
        default: m === mode,
      }))
    );

  const rows = [
    new ActionRowBuilder().addComponents(modeMenu),
  ];

  if (totalPages > 1) {
    const windowSize = Math.min(
      totalPages,
      MAX_SELECT_OPTIONS
    );

    const windowStart = Math.max(
      0,
      Math.min(
        page - Math.floor(windowSize / 2),
        totalPages - windowSize
      )
    );

    const options = [];

    for (
      let p = windowStart;
      p < windowStart + windowSize;
      p++
    ) {
      options.push({
        label: `Page ${p + 1}`,
        description:
          `Ranks ${p * PAGE_SIZE + 1}-${Math.min(
            total,
            (p + 1) * PAGE_SIZE
          )}`,
        value: String(p),
        default: p === page,
      });
    }

    rows.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('lb_page_select')
          .setPlaceholder(
            `Jump to a page (currently ${page + 1} of ${totalPages})`
          )
          .setDisabled(disabled)
          .addOptions(options)
      )
    );
  }

  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('lb_prev')
        .setLabel('Previous')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled || page <= 0),

      new ButtonBuilder()
        .setCustomId('lb_jump')
        .setLabel(`Page ${page + 1}/${totalPages}`)
        .setStyle(ButtonStyle.Primary)
        .setDisabled(disabled || totalPages <= 1),

      new ButtonBuilder()
        .setCustomId('lb_next')
        .setLabel('Next')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(
          disabled || page >= totalPages - 1
        )
    )
  );

  return rows;
}

async function renderPage({
  client,
  guild,
  mode,
  slice,
  start,
  rangeEnd,
  page,
  totalPages,
  topValue,
}) {
  const meta = MODE_META[mode];

  const levelingConfig = await getLevelingConfig(
    client,
    guild.id
  );

  const curveConfig =
    levelingConfig?.curveConfig || {};

  const users = await resolveUsers(
    client,
    guild,
    slice.map((entry) => entry.userId)
  );

  const cardEntries = slice.map((entry) => {
    const { member, user } = users.get(entry.userId);

    let primary;
    let secondary;
    let barPct;

    if (mode === 'total') {
      const atCap =
        Number.isFinite(Number(curveConfig.maxLevel)) &&
        entry.level >= Number(curveConfig.maxLevel);

      const needed = atCap
        ? 0
        : getXpToNextLevel(
            entry.level,
            curveConfig
          );

      barPct = atCap
        ? 100
        : Math.max(
            0,
            Math.min(
              100,
              Math.floor(
                (
                  entry.xp /
                  Math.max(1, needed)
                ) * 100
              )
            )
          );

      primary =
        `LVL ${entry.level} | ${compact(entry.totalXp)} total`;

      secondary = atCap
        ? 'MAX LEVEL'
        : `${compact(entry.xp)} / ${compact(needed)} XP (${barPct}%)`;
    } else {
      barPct = topValue > 0
        ? Math.round((entry.value / topValue) * 100)
        : 0;

      primary = `LVL ${entry.level}`;

      if (mode === 'weekly') {
        secondary = `+${compact(entry.value)} XP this week`;
      } else if (mode === 'monthly') {
        secondary = `+${compact(entry.value)} XP this month`;
      } else if (mode === 'reactions') {
        secondary = `${compact(entry.value)} reactions received`;
      } else {
        secondary = `${formatDuration(entry.value)} in voice`;
      }
    }

    return {
      rank: entry.rank,
      userId: entry.userId,
      user,
      displayName:
        member?.displayName ||
        user?.globalName ||
        user?.username ||
        null,
      level: entry.level,
      primary,
      secondary,
      barPct,
    };
  });

  const fileName =
    `leaderboard-${mode}-p${page + 1}.png`;

  const attachment =
    await generateLeaderboardCardAttachment({
      guildName: guild?.name || 'Server',
      subtitle:
        `${meta.label} | Page ${page + 1}/${totalPages} | Ranks ${start + 1}-${rangeEnd}`,
      entries: cardEntries,
      fileName,
    });

  if (attachment?.attachment) {
    return {
      png: attachment.attachment,
      fileName,
      textLines: null,
    };
  }

  const textLines = cardEntries.map(
    (row) =>
      `**#${row.rank}** <@${row.userId}> — Level ${row.level} • ${row.secondary}`
  );

  return {
    png: null,
    fileName,
    textLines,
  };
}

async function buildPagePayload({
  guild,
  client,
  mode,
  page,
  replaceAttachments = false,
}) {
  const validMode = MODE_META[mode]
    ? mode
    : 'total';

  const meta = MODE_META[validMode];

  const {
    entries,
    version,
  } = await getLeaderboardView(
    client,
    guild.id,
    validMode
  );

  const total = entries.length;

  const totalPages = Math.max(
    1,
    Math.ceil(total / PAGE_SIZE)
  );

  const safePage = Math.max(
    0,
    Math.min(
      Number.isFinite(page) ? page : 0,
      totalPages - 1
    )
  );

  const start = safePage * PAGE_SIZE;

  const slice = entries.slice(
    start,
    start + PAGE_SIZE
  );

  const rangeEnd = start + slice.length;

  const cacheKey =
    `${guild.id}:${validMode}:${safePage}:${version}`;

  let rendered = getCachedPageCard(cacheKey);

  if (!rendered) {
    rendered = await renderPage({
      client,
      guild,
      mode: validMode,
      slice,
      start,
      rangeEnd,
      page: safePage,
      totalPages,
      topValue: entries[0]?.value || 0,
    });

    setCachedPageCard(cacheKey, rendered);
  }

  let resetLine = '';

  if (validMode === 'weekly') {
    resetLine =
      `\nResets <t:${getWeeklyXpCountdown().unixTimestamp}:R>`;
  }

  if (validMode === 'monthly') {
    resetLine =
      `\nResets <t:${getMonthlyXpCountdown().unixTimestamp}:R>`;
  }

  const embed = new EmbedBuilder()
    .setColor(EMERALD_COLOR)
    .setTitle(
      `${guild?.name || 'Server'} — ${meta.label}`
    )
    .setFooter({
      text:
        `Page ${safePage + 1} of ${totalPages} • ${total.toLocaleString('en-US')} ranked member${total === 1 ? '' : 's'}`,
    });

  const payload = {
    content: null,
    embeds: [embed],
    files: [],
    components: buildComponents(
      safePage,
      totalPages,
      total,
      validMode,
      false
    ),
  };

  if (total === 0) {
    embed.setDescription(
      `${meta.subtitle}${resetLine}\n\nThere is no activity recorded for this leaderboard yet.`
    );
  } else if (rendered.png) {
    embed
      .setDescription(
        `${meta.subtitle} • Ranks **${start + 1}–${rangeEnd}** of **${total.toLocaleString('en-US')}**${resetLine}`
      )
      .setImage(`attachment://${rendered.fileName}`);

    payload.files = [
      new AttachmentBuilder(
        rendered.png,
        { name: rendered.fileName }
      ),
    ];
  } else {
    embed.setDescription(
      `${meta.subtitle}${resetLine}\n\n${rendered.textLines.join('\n')}`
    );
  }

  if (replaceAttachments) {
    payload.attachments = [];
  }

  return {
    payload,
    page: safePage,
    totalPages,
    total,
  };
}

async function getReplyMessage(interaction) {
  try {
    if (typeof interaction.fetchReply === 'function') {
      const message = await interaction.fetchReply();

      if (message) return message;
    }
  } catch (error) {
    logger.debug(
      'Leaderboard: fetchReply failed:',
      error?.message || error
    );
  }

  return interaction._responseCoordinator
    ?.getReplyMessage?.() || null;
}

export default {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription(
      "Shows the server's XP leaderboard with multiple views and pages"
    )
    .setDMPermission(false),

  category: 'Leveling',

  async execute(interaction, config, client) {
    await InteractionHelper.safeDefer(interaction);

    const levelingConfig = await getLevelingConfig(
      client,
      interaction.guildId
    );

    if (!levelingConfig?.enabled) {
      await InteractionHelper.safeEditReply(
        interaction,
        {
          embeds: [
            new EmbedBuilder()
              .setColor('#f1c40f')
              .setTitle('Leveling Disabled')
              .setDescription(
                'The leveling system is currently disabled on this server.'
              ),
          ],
          flags: MessageFlags.Ephemeral,
        }
      );

      return;
    }

    const overall = await getLeaderboardView(
      client,
      interaction.guildId,
      'total'
    );

    let currentPage = 0;
    let currentMode = 'total';
    let lastTotalPages = 1;
    let lastTotal = overall.entries.length;

    const initial = await buildPagePayload({
      guild: interaction.guild,
      client,
      mode: currentMode,
      page: currentPage,
    });

    currentPage = initial.page;
    lastTotalPages = initial.totalPages;
    lastTotal = initial.total;

    await InteractionHelper.safeEditReply(
      interaction,
      initial.payload
    );

    const replyMsg = await getReplyMessage(interaction);

    if (
      !replyMsg ||
      typeof replyMsg.createMessageComponentCollector !== 'function'
    ) {
      logger.warn(
        'Leaderboard: could not get the reply message, page controls will not respond.'
      );

      return;
    }

    const collector =
      replyMsg.createMessageComponentCollector({
        time: COLLECTOR_TIME_MS,
      });

    const showPage = async (ackedInteraction) => {
      const next = await buildPagePayload({
        guild: interaction.guild,
        client,
        mode: currentMode,
        page: currentPage,
        replaceAttachments: true,
      });

      currentPage = next.page;
      lastTotalPages = next.totalPages;
      lastTotal = next.total;

      await ackedInteraction.editReply(next.payload);
    };

    collector.on('collect', async (compInt) => {
      try {
        if (compInt.user.id !== interaction.user.id) {
          await compInt.reply({
            content:
              'Only the person who ran `/leaderboard` can use these controls.',
            flags: MessageFlags.Ephemeral,
          }).catch(() => {});

          return;
        }

        if (
          compInt.isButton() &&
          compInt.customId === 'lb_jump'
        ) {
          const { entries } = await getLeaderboardView(
            client,
            interaction.guildId,
            currentMode
          );

          const totalPages = Math.max(
            1,
            Math.ceil(entries.length / PAGE_SIZE)
          );

          const modalId =
            `lb_jump_modal_${compInt.id}`;

          const modal = new ModalBuilder()
            .setCustomId(modalId)
            .setTitle('Jump to Leaderboard Page');

          const input = new TextInputBuilder()
            .setCustomId('lb_jump_page_input')
            .setLabel(
              `Page number (1 - ${totalPages})`
            )
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('1')
            .setRequired(true)
            .setMinLength(1)
            .setMaxLength(5);

          modal.addComponents(
            new ActionRowBuilder().addComponents(input)
          );

          await compInt.showModal(modal);

          const modalSub = await compInt
            .awaitModalSubmit({
              time: 60_000,
              filter: (modalInteraction) =>
                modalInteraction.customId === modalId &&
                modalInteraction.user.id === interaction.user.id,
            })
            .catch(() => null);

          if (!modalSub) return;

          const targetPageNum = Number.parseInt(
            modalSub.fields
              .getTextInputValue('lb_jump_page_input')
              .trim(),
            10
          );

          if (
            !Number.isInteger(targetPageNum) ||
            targetPageNum < 1 ||
            targetPageNum > totalPages
          ) {
            await modalSub.reply({
              content:
                `Please enter a valid page number between **1** and **${totalPages}**.`,
              flags: MessageFlags.Ephemeral,
            }).catch(() => {});

            return;
          }

          await modalSub.deferUpdate();

          currentPage = targetPageNum - 1;

          await showPage(modalSub);

          return;
        }

        // Acknowledge first to avoid Discord's interaction timeout.
        await compInt.deferUpdate();

        if (
          compInt.isStringSelectMenu() &&
          compInt.customId === 'lb_mode_select'
        ) {
          const picked = compInt.values?.[0];

          currentMode = MODE_META[picked]
            ? picked
            : 'total';

          currentPage = 0;
        } else if (
          compInt.isStringSelectMenu() &&
          compInt.customId === 'lb_page_select'
        ) {
          currentPage = Math.max(
            0,
            Number.parseInt(compInt.values?.[0], 10) || 0
          );
        } else if (
          compInt.isButton() &&
          compInt.customId === 'lb_prev'
        ) {
          currentPage = Math.max(
            0,
            currentPage - 1
          );
        } else if (
          compInt.isButton() &&
          compInt.customId === 'lb_next'
        ) {
          currentPage += 1;
        }

        await showPage(compInt);
      } catch (error) {
        logger.error(
          'Error in leaderboard collector:',
          error
        );
      }
    });

    collector.on('end', async () => {
      await replyMsg.edit({
        components: buildComponents(
          currentPage,
          lastTotalPages,
          lastTotal,
          currentMode,
          true
        ),
      }).catch(() => {});
    });

    logger.debug(
      `Leaderboard displayed for guild ${interaction.guildId}`
    );
  },
};
