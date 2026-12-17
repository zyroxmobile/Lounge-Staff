import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { formatCrystalAmount } from '../../utils/economy.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { getEconomyPrefix } from '../../utils/database.js';

export default {
    data: new SlashCommandBuilder()
        .setName('eleaderboard')
        .setDescription("View the server's top 10 Crystal holders.")
        .setDMPermission(false),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const guildId = interaction.guildId;
        logger.debug('[ECONOMY] Leaderboard requested', { guildId });

        const prefix = getEconomyPrefix(guildId);
        let allKeys = await client.db.list(prefix);
        if (!Array.isArray(allKeys)) {
            allKeys = [];
        }

        if (allKeys.length === 0) {
            throw createError(
                'No economy data found',
                ErrorTypes.VALIDATION,
                'No Crystal economy data found for this server yet.'
            );
        }

        const allUserData = [];
        for (const key of allKeys) {
            const userId = key.replace(prefix, '');
            const userData = await client.db.get(key);
            if (userData) {
                allUserData.push({
                    userId,
                    netWorth: (userData.wallet || 0) + (userData.bank || 0),
                });
            }
        }

        allUserData.sort((a, b) => b.netWorth - a.netWorth);

        const topUsers = allUserData.slice(0, 10);
        const userRank = allUserData.findIndex((u) => u.userId === interaction.user.id) + 1;
        const rankEmoji = ['🥇', '🥈', '🥉'];

        const leaderboardEntries = topUsers.map((user, i) => {
            const rank = i + 1;
            const emoji = rankEmoji[i] || `**#${rank}**`;
            return `${emoji} <@${user.userId}> — ${formatCrystalAmount(user.netWorth)}`;
        });

        logger.info('[ECONOMY] Leaderboard generated', {
            guildId,
            userCount: allUserData.length,
            userRank,
        });

        const description = leaderboardEntries.length > 0
            ? leaderboardEntries.join('\n')
            : 'No Crystal economy data is available for this server yet.';

        const embed = createEmbed({
            title: '◈ Crystal Wealth Leaderboard',
            description,
            footer: `Your Rank: ${userRank > 0 ? `#${userRank}` : 'Unranked'}`,
        });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'eleaderboard' })
};
