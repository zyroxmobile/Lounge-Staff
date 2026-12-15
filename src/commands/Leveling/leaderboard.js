import { SlashCommandBuilder, EmbedBuilder, MessageFlags } from 'discord.js';
import { logger } from '../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import { getLeaderboard, getLevelingConfig, getXpForLevel } from '../../services/leveling/leveling.js';
import { generateLeaderboardCardAttachment } from '../../utils/levelingCard.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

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
            .setDescription('The leveling system is currently disabled on this server.')
        ],
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const leaderboard = await getLeaderboard(client, interaction.guildId, 10);

    if (leaderboard.length === 0) {
      throw new TitanBotError(
        'No leaderboard data found',
        ErrorTypes.DATABASE,
        'No level data found yet. Start chatting to gain XP!'
      );
    }

    const enrichedRows = await Promise.all(
      leaderboard.map(async (entry, index) => {
        const member = await interaction.guild.members.fetch(entry.userId).catch(() => null);
        const xpForNextLevel = Math.max(1, getXpForLevel(entry.level + 1) || 100);
        return {
          rank: index + 1,
          userId: entry.userId,
          user: member?.user || { id: entry.userId, username: `user_${entry.userId.slice(-4)}`, displayAvatarURL: () => null },
          displayName: member?.displayName || null,
          level: entry.level ?? 0,
          xp: entry.xp ?? 0,
          xpNeeded: xpForNextLevel,
        };
      })
    );

    const cardAttachment = await generateLeaderboardCardAttachment({
      guildName: interaction.guild?.name || 'Server',
      entries: enrichedRows,
    });

    if (cardAttachment) {
      await InteractionHelper.safeEditReply(interaction, {
        files: [cardAttachment],
      });
    } else {
      const embed = new EmbedBuilder()
        .setTitle('Level Leaderboard')
        .setColor('#2ecc71')
        .setDescription('Top 10 most active members in this server:')
        .setTimestamp();

      const leaderboardText = enrichedRows.map((row) => {
        const mention = `<@${row.userId}>`;
        const rankPrefix =
          row.rank === 1 ? '🥇' : row.rank === 2 ? '🥈' : row.rank === 3 ? '🥉' : `**${row.rank}.**`;
        return `${rankPrefix} ${mention} - Level ${row.level} (${row.xp}/${row.xpNeeded} XP)`;
      });

      embed.addFields({
        name: 'Rankings',
        value: leaderboardText.join('\n')
      });

      await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }

    logger.debug(`Leaderboard displayed for guild ${interaction.guildId}`);
  }
};
