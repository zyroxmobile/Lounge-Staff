import {
  SlashCommandBuilder,
  EmbedBuilder,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} from 'discord.js';
import { logger } from '../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import {
  getUserLevelData,
  getLevelingConfig,
  getXpForLevel,
  getLeaderboard,
} from '../../services/leveling/leveling.js';
import { getCachedUserRank } from '../../services/leveling/leaderboardCache.js';
import { generateRankCardAttachment } from '../../utils/levelingCard.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const EMERALD_COLOR = '#2ECC71';

function buildProfileUrl(guildId, userId) {
  const base = (process.env.RANK_PROFILE_BASE_URL || process.env.LEVEL_PROFILE_URL || '').trim();
  if (!base) return null;
  const normalized = base.replace(/\/+$/, '');
  return `${normalized}/users/${encodeURIComponent(userId)}?guild=${encodeURIComponent(guildId)}`;
}

function buildActionRows({ guildId, userId, isTextMode, disabled = false }) {
  const toggleId = `rank_mode_${guildId}_${userId}`;
  const toggleBtn = new ButtonBuilder()
    .setCustomId(toggleId)
    .setLabel(isTextMode ? 'Card mode' : 'Text mode')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);

  const buttons = [toggleBtn];
  const profileUrl = buildProfileUrl(guildId, userId);
  if (profileUrl) {
    buttons.push(
      new ButtonBuilder()
        .setLabel('Profile')
        .setStyle(ButtonStyle.Link)
        .setURL(profileUrl)
    );
  }

  return [new ActionRowBuilder().addComponents(buttons)];
}

function buildTextModeEmbed({ member, targetUser, stats, rank, xpNeeded, progress }) {
  const xpRemaining = Math.max(0, xpNeeded - stats.xp);
  const progressBar = createProgressBar(progress, 16);
  const lines = [
    `**Level ${stats.level}** · Rank **${rank > 0 ? `#${rank}` : 'Unranked'}** · Prestige **${stats.prestige}**`,
    `${progressBar} **${progress}%** (${stats.xp.toLocaleString()} / ${xpNeeded.toLocaleString()} XP)`,
    `${xpRemaining.toLocaleString()} XP to Level ${stats.level + 1}`,
    `Lifetime XP: **${stats.totalXp.toLocaleString()}** · Current XP: **${stats.xp.toLocaleString()}**`,
  ];

  if (typeof stats.messagesCount === 'number') {
    lines.push(`XP-earning messages: **${stats.messagesCount.toLocaleString()}**`);
  }

  return new EmbedBuilder()
    .setColor(EMERALD_COLOR)
    .setAuthor({
      name: `${member.displayName} (@${targetUser.username})`,
      iconURL: targetUser.displayAvatarURL({ forceStatic: true }),
    })
    .setDescription(lines.join('\n'));
}

export default {
  data: new SlashCommandBuilder()
    .setName('rank')
    .setDescription("Check your or another member's rank and level")
    .addUserOption((option) =>
      option
        .setName('user')
        .setDescription('The user to check the rank of')
        .setRequired(false)
    )
    .setDMPermission(false),
  category: 'Leveling',

  async execute(interaction, config, client) {
    try {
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

      const targetUser = interaction.options.getUser('user') || interaction.user;
      const member = await interaction.guild.members
        .fetch(targetUser.id)
        .catch(() => null);

      if (!member) {
        throw new TitanBotError(
          `User ${targetUser.id} not found in guild`,
          ErrorTypes.USER_INPUT,
          'Could not find the specified user in this server.'
        );
      }

      const userData = await getUserLevelData(client, interaction.guildId, targetUser.id);
      const rawMessages = userData?.messages ?? userData?.messageCount ?? userData?.xpMessages ?? null;
      const stats = {
        level: Number(userData?.level ?? 0),
        xp: Number(userData?.xp ?? 0),
        totalXp: Number(userData?.totalXp ?? userData?.lifetimeXp ?? userData?.xp ?? 0),
        prestige: Number(userData?.prestige ?? 0),
        messagesCount:
          typeof rawMessages === 'number' && Number.isFinite(rawMessages) ? rawMessages : null,
      };

      const xpNeeded = Math.max(1, getXpForLevel(stats.level + 1) || 100);
      const progress =
        stats.xp >= 0
          ? Math.max(0, Math.min(100, Math.floor((stats.xp / xpNeeded) * 100)))
          : 0;

      let rank = Number(userData?.rank) || 0;
      if (!rank) {
        rank = await getCachedUserRank(client, interaction.guildId, targetUser.id).catch(() => 0);
      }
      if (!rank) {
        let leaderboard = await getLeaderboard(client, interaction.guildId, 500).catch(() => []);
        if (!Array.isArray(leaderboard) || leaderboard.length === 0) {
          leaderboard = await getLeaderboard(client, interaction.guildId).catch(() => []);
        }
        const sorted = [...leaderboard].sort((a, b) => {
          const totalA = Number(a?.totalXp ?? a?.xp ?? 0);
          const totalB = Number(b?.totalXp ?? b?.xp ?? 0);
          if (totalB !== totalA) return totalB - totalA;
          const lvlDiff = Number(b?.level ?? 0) - Number(a?.level ?? 0);
          if (lvlDiff !== 0) return lvlDiff;
          return Number(b?.xp ?? 0) - Number(a?.xp ?? 0);
        });
        const idx = sorted.findIndex((entry) => String(entry.userId) === String(targetUser.id));
        if (idx !== -1) rank = idx + 1;
      }

      const cardAttachment = await generateRankCardAttachment({
        user: targetUser,
        displayName: member.displayName,
        level: stats.level,
        xp: stats.xp,
        xpNeeded,
        totalXp: stats.totalXp,
        rank: rank > 0 ? rank : null,
        prestige: stats.prestige,
        messagesCount: stats.messagesCount,
      });

      let isTextMode = !cardAttachment;
      const components = buildActionRows({
        guildId: interaction.guildId,
        userId: targetUser.id,
        isTextMode,
      });

      const renderPayload = (textMode, disabled = false) => {
        const rows = buildActionRows({
          guildId: interaction.guildId,
          userId: targetUser.id,
          isTextMode: textMode,
          disabled,
        });

        if (textMode || !cardAttachment) {
          return {
            embeds: [
              buildTextModeEmbed({
                member,
                targetUser,
                stats,
                rank,
                xpNeeded,
                progress,
              }),
            ],
            files: [],
            components: rows,
          };
        }

        const fileName = cardAttachment.name || 'rank-card.png';
        cardAttachment.setName(fileName);
        const embed = new EmbedBuilder()
          .setColor(EMERALD_COLOR)
          .setTitle(`${member.displayName}'s Rank Card`)
          .setImage(`attachment://${fileName}`);

        return {
          embeds: [embed],
          files: [cardAttachment],
          components: rows,
        };
      };

      const replyMessage = await InteractionHelper.safeEditReply(interaction, renderPayload(isTextMode));
      if (!replyMessage?.createMessageComponentCollector) return;

      const toggleCustomId = `rank_mode_${interaction.guildId}_${targetUser.id}`;
      const collector = replyMessage.createMessageComponentCollector({
        componentType: ComponentType.Button,
        filter: (btn) => btn.customId === toggleCustomId,
        time: 180_000,
      });

      collector.on('collect', async (btnInteraction) => {
        if (btnInteraction.user.id !== interaction.user.id) {
          await btnInteraction.reply({
            content: 'Only the person who ran `/rank` can toggle view mode.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        isTextMode = !isTextMode;
        await btnInteraction.update(renderPayload(isTextMode));
      });

      collector.on('end', async () => {
        await InteractionHelper.safeEditReply(interaction, {
          components: buildActionRows({
            guildId: interaction.guildId,
            userId: targetUser.id,
            isTextMode,
            disabled: true,
          }),
        }).catch(() => {});
      });

      logger.debug(`Rank checked for user ${targetUser.id} in guild ${interaction.guildId}`);
    } catch (error) {
      if (error instanceof TitanBotError) {
        await InteractionHelper.safeEditReply(interaction, {
          embeds: [
            new EmbedBuilder()
              .setColor('#e74c3c')
              .setTitle('Rank Error')
              .setDescription(error.userMessage || error.message),
          ],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      logger.error('Error executing /rank command:', error);
      await InteractionHelper.safeEditReply(interaction, {
        embeds: [
          new EmbedBuilder()
            .setColor('#e74c3c')
            .setTitle('Rank Error')
            .setDescription('An error occurred while fetching rank information.'),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }
  },
};

function createProgressBar(percentage, length = 10) {
  if (percentage < 0 || percentage > 100) {
    percentage = Math.max(0, Math.min(100, percentage));
  }
  const filled = Math.round((percentage / 100) * length);
  return '■'.repeat(filled) + '□'.repeat(length - filled);
}
