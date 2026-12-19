import { SlashCommandBuilder, EmbedBuilder, MessageFlags } from 'discord.js';
import { logger } from '../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import {
  getUserLevelData,
  getLevelingConfig,
  getXpToNextLevel,
} from '../../services/leveling/leveling.js';
import { getCachedUserRank } from '../../services/leveling/leaderboardCache.js';
import { generateRankCardAttachment } from '../../utils/levelingCard.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const EMERALD_COLOR = '#2ECC71';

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
      const safeUserData = {
        level: Number(userData?.level ?? 0),
        xp: Number(userData?.xp ?? 0),
        totalXp: Number(userData?.totalXp ?? userData?.xp ?? 0),
      };

      const xpNeeded = getXpToNextLevel(safeUserData.level);
      const progress =
        safeUserData.xp >= 0
          ? Math.max(0, Math.min(100, Math.floor((safeUserData.xp / xpNeeded) * 100)))
          : 0;
      const progressBar = createProgressBar(progress, 20);

      // Rank comes from the live leaderboard cache (database-backed, no member fetch, no row cap),
      // so it is always a real number - even for members who have no XP yet.
      const rank = await getCachedUserRank(client, interaction.guildId, targetUser.id);

      const cardAttachment = await generateRankCardAttachment({
        user: targetUser,
        displayName: member.displayName,
        level: safeUserData.level,
        xp: safeUserData.xp,
        xpNeeded,
        totalXp: safeUserData.totalXp,
        rank: rank > 0 ? rank : null,
      });

      if (cardAttachment) {
        const fileName = cardAttachment.name || 'rank-card.png';
        cardAttachment.setName(fileName);

        const embed = new EmbedBuilder()
          .setColor(EMERALD_COLOR)
          .setTitle(`${member.displayName}'s Rank Card`)
          .setImage(`attachment://${fileName}`);

        await InteractionHelper.safeEditReply(interaction, {
          embeds: [embed],
          files: [cardAttachment],
        });
      } else {
        const embed = new EmbedBuilder()
          .setTitle(`${member.displayName}'s Rank`)
          .setThumbnail(member.displayAvatarURL({ dynamic: true }))
          .addFields(
            {
              name: 'Rank',
              value: rank > 0 ? `#${rank}` : 'Unranked',
              inline: true,
            },
            {
              name: 'Level',
              value: safeUserData.level.toString(),
              inline: true,
            },
            {
              name: 'XP',
              value: `${safeUserData.xp}/${xpNeeded}`,
              inline: true,
            },
            {
              name: 'Total XP',
              value: safeUserData.totalXp.toString(),
              inline: true,
            },
            {
              name: `Progress to Level ${safeUserData.level + 1}`,
              value: `${progressBar} ${progress}%`,
            }
          )
          .setColor(EMERALD_COLOR);

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
      }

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
