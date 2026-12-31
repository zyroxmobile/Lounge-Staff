import { SlashCommandBuilder } from 'discord.js';
import { pgConfig } from '../../config/database/postgres.js';
import { createEmbed } from '../../utils/embeds.js';
import { formatCrystalAmount } from '../../utils/economy.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const ACCOUNT_TABLE = pgConfig.tables.economy_accounts;

export default {
    data: new SlashCommandBuilder()
        .setName('eleaderboard')
        .setDescription("View the server's top 10 Crystal holders.")
        .setDMPermission(false),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const guildId = interaction.guildId;
        const pool = client?.db?.pool;

        if (!pool || typeof pool.query !== 'function') {
            throw createError(
                'Economy database unavailable',
                ErrorTypes.DATABASE,
                'The economy leaderboard is temporarily unavailable. Please try again later.',
                { guildId }
            );
        }

        logger.debug('[ECONOMY] PostgreSQL leaderboard requested', { guildId });

        const result = await pool.query(
            `SELECT
                user_id,
                pouch_balance,
                bank_balance,
                (pouch_balance + bank_balance) AS net_worth
             FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1
             ORDER BY net_worth DESC, user_id ASC
             LIMIT 10`,
            [guildId]
        );

        const topUsers = result.rows.map((row) => ({
            userId: row.user_id,
            netWorth: Number(row.net_worth),
        }));

        const rankResult = await pool.query(
            `SELECT COUNT(*) + 1 AS user_rank
             FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1
               AND (pouch_balance + bank_balance) > (
                   SELECT (pouch_balance + bank_balance)
                   FROM ${ACCOUNT_TABLE}
                   WHERE guild_id = $1 AND user_id = $2
               )`,
            [guildId, interaction.user.id]
        );

        const hasAccount = await pool.query(
            `SELECT 1
             FROM ${ACCOUNT_TABLE}
             WHERE guild_id = $1 AND user_id = $2
             LIMIT 1`,
            [guildId, interaction.user.id]
        );

        const userRank = hasAccount.rows.length
            ? Number(rankResult.rows[0]?.user_rank || 0)
            : 0;

        if (topUsers.length === 0) {
            throw createError(
                'No economy accounts found',
                ErrorTypes.VALIDATION,
                'No Crystal economy accounts have been created for this server yet.',
                { guildId }
            );
        }

        const rankEmoji = ['🥇', '🥈', '🥉'];

        const leaderboardEntries = topUsers.map((user, index) => {
            const rank = index + 1;
            const marker = rankEmoji[index] || `**#${rank}**`;

            return `${marker} <@${user.userId}> — ${formatCrystalAmount(user.netWorth)}`;
        });

        logger.info('[ECONOMY] PostgreSQL leaderboard generated', {
            guildId,
            userCount: topUsers.length,
            userRank,
        });

        const embed = createEmbed({
            title: '◈ Crystal Wealth Leaderboard',
            description: leaderboardEntries.join('\n'),
            footer: `Your Rank: ${userRank > 0 ? `#${userRank}` : 'Unranked'}`,
        });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'eleaderboard' }),
};
