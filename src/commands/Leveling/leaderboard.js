import {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  MessageFlags,
} from 'discord.js';
import { logger } from '../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import { getLeaderboard, getLevelingConfig, getXpForLevel } from '../../services/leveling/leveling.js';
import { generateLeaderboardCardAttachment } from '../../utils/levelingCard.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const PAGE_SIZE = 10;

export default {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription("Shows the server's level leaderboard")
    .setDMPermission(false),
  category: 'Leveling',

  async execute(interaction, config, client) {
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

    // Use a safe limit supported by getLeaderboard (with fallback to default limit)
    let rawLeaderboard = await getLeaderboard(client, interaction.guildId, 100).catch(() => []);
    if (!Array.isArray(rawLeaderboard) || rawLeaderboard.length === 0) {
      rawLeaderboard = await getLeaderboard(client, interaction.guildId).catch(() => []);
    }

    if (!Array.isArray(rawLeaderboard) || rawLeaderboard.length === 0) {
      throw new TitanBotError(
        'No leaderboard data found',
        ErrorTypes.DATABASE,
        'No level data found yet. Start chatting to gain XP!'
      );
    }

    let page = 0;
    let mode = 'level'; // 'level' = current level progress | 'total' = overall XP

    const buildPayload = async () => {
      const sorted = [...rawLeaderboard].sort((a, b) => {
        if (mode === 'total') {
          const totalDiff = Number(b?.totalXp ?? b?.xp ?? 0) - Number(a?.totalXp ?? a?.xp ?? 0);
          if (totalDiff !== 0) return totalDiff;
          return Number(b?.level ?? 0) - Number(a?.level ?? 0);
        }
        const lvlDiff = Number(b?.level ?? 0) - Number(a?.level ?? 0);
        if (lvlDiff !== 0) return lvlDiff;
        const xpDiff = Number(b?.xp ?? 0) - Number(a?.xp ?? 0);
        if (xpDiff !== 0) return xpDiff;
        return Number(b?.totalXp ?? 0) - Number(a?.totalXp ?? 0);
      });

      const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
      page = Math.max(0, Math.min(page, totalPages - 1));

      const start = page * PAGE_SIZE;
      const slice = sorted.slice(start, start + PAGE_SIZE);

      const enrichedRows = await Promise.all(
        slice.map(async (entry, i) => {
          const rankNum = start + i + 1;
          const member = await interaction.guild.members.fetch(entry.userId).catch(() => null);
          const lvl = Number(entry.level ?? 0);
          const curXp = Number(entry.xp ?? 0);
          const totalXp = Number(entry.totalXp ?? curXp);
          const xpForNextLevel = Math.max(1, getXpForLevel(lvl + 1) || 100);

          const topTotal = Math.max(1, Number(sorted[0]?.totalXp ?? sorted[0]?.xp ?? 1));
          const barXp = mode === 'total' ? totalXp : curXp;
          const barNeeded = mode === 'total' ? topTotal : xpForNextLevel;

          return {
            rank: rankNum,
            userId: entry.userId,
            user: member?.user || {
              id: entry.userId,
              username: `user_${String(entry.userId).slice(-4)}`,
              displayAvatarURL: () => null,
            },
            displayName: member?.displayName || null,
            level: lvl,
            xp: barXp,
            xpNeeded: barNeeded,
            rawXp: curXp,
            rawTotalXp: totalXp,
            xpForNextLevel,
          };
        })
      );

      const rangeStart = start + 1;
      const rangeEnd = start + slice.length;
      const modeLabel = mode === 'total' ? 'Overall XP' : 'Level Progress';

      const cardAttachment = await generateLeaderboardCardAttachment({
        guildName: `${interaction.guild?.name || 'Server'} (${rangeStart}-${rangeEnd} • ${modeLabel})`,
        entries: enrichedRows,
      });

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('lb_prev')
          .setLabel('Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page <= 0),
        new ButtonBuilder()
          .setCustomId('lb_next')
          .setLabel('Next')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page >= totalPages - 1),
        new ButtonBuilder()
          .setCustomId('lb_mode')
          .setLabel(mode === 'level' ? 'View: Overall XP' : 'View: Level Progress')
          .setStyle(ButtonStyle.Primary)
      );

      if (cardAttachment) {
        return {
          content: `Page **${page + 1}/${totalPages}** (Ranks **${rangeStart}–${rangeEnd}**) • Filter: **${modeLabel}**`,
          files: [cardAttachment],
          embeds: [],
          components: [row],
        };
      }

      const embed = new EmbedBuilder()
        .setTitle(`Level Leaderboard (${rangeStart}–${rangeEnd})`)
        .setColor('#2ecc71')
        .setDescription(
          enrichedRows
            .map((r) => `**#${r.rank}** <@${r.userId}> — Level ${r.level} • ${r.rawXp}/${r.xpForNextLevel} XP (Total: ${r.rawTotalXp})`)
            .join('\n')
        )
        .setFooter({ text: `Page ${page + 1} of ${totalPages} • ${modeLabel}` });

      return { content: null, files: [], embeds: [embed], components: [row] };
    };

    const replyMsg = await InteractionHelper.safeEditReply(interaction, await buildPayload());
    if (!replyMsg) return;

    const collector = replyMsg.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: 120_000,
    });

    collector.on('collect', async (btnInt) => {
      if (btnInt.user.id !== interaction.user.id) {
        await btnInt.reply({
          content: 'Only the person who ran `/leaderboard` can use these controls.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (btnInt.customId === 'lb_prev') {
        page = Math.max(0, page - 1);
      } else if (btnInt.customId === 'lb_next') {
        page += 1;
      } else if (btnInt.customId === 'lb_mode') {
        mode = mode === 'level' ? 'total' : 'level';
        page = 0;
      }

      await btnInt.deferUpdate();
      await interaction.editReply(await buildPayload());
    });

    collector.on('end', async () => {
      await interaction.editReply({ components: [] }).catch(() => {});
    });

    logger.debug(`Leaderboard displayed for guild ${interaction.guildId}`);
  },
};
