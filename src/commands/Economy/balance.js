import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import {
    getEconomyData,
    getMaxBankCapacity,
    formatCrystalAmount,
    getJobTierConfig,
} from '../../utils/economy.js';
import { getOrCreateEconomyAccount } from '../../services/economyAccountService.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('balance')
        .setDescription("Check your or someone else's Crystal balance, job tier, and streak")
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('User to check Crystal balance for')
                .setRequired(false)
        ),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const targetUser = interaction.options.getUser('user') || interaction.user;
        const guildId = interaction.guildId;

        if (targetUser.bot) {
            throw createError(
                'Bot user queried for balance',
                ErrorTypes.VALIDATION,
                "Bots don't carry Crystals in the lounge."
            );
        }

        const [account, userData] = await Promise.all([
            getOrCreateEconomyAccount(client, guildId, targetUser.id),
            getEconomyData(client, guildId, targetUser.id),
        ]);

        if (!account) {
            throw createError(
                'Failed to load economy account',
                ErrorTypes.DATABASE,
                'Failed to load Crystal balance data. Please try again later.',
                { userId: targetUser.id, guildId }
            );
        }

        const pouch = account.pouchBalance;
        const bank = account.bankBalance;
        const maxBank = getMaxBankCapacity(userData);
        const tierConfig = getJobTierConfig(userData.jobTier || 1);
        const streak = Number(userData.dailyStreak || 0);

        const embed = createEmbed({
            title: `${targetUser.username}'s Crystal Vault`,
            description: `Current Crystal holdings and career status for ${targetUser.username}.`,
        }).addFields(
            {
                name: '◈ Pouch',
                value: formatCrystalAmount(pouch),
                inline: true,
            },
            {
                name: '🏦 Bank',
                value: `${formatCrystalAmount(bank)} / ${formatCrystalAmount(maxBank)}`,
                inline: true,
            },
            {
                name: '✦ Total Crystals',
                value: formatCrystalAmount(pouch + bank),
                inline: true,
            },
            {
                name: '💼 Job & Shifts',
                value: `Tier ${tierConfig.tier}: **${tierConfig.title}** (${userData.shiftsCompleted || 0} shifts, ${userData.shiftDays || 0}d)`,
                inline: true,
            },
            {
                name: '🔥 Daily Streak',
                value: `${streak} day${streak === 1 ? '' : 's'}`,
                inline: true,
            }
        ).setFooter({
            text: `Requested by ${interaction.user.tag}`,
            iconURL: interaction.user.displayAvatarURL(),
        });

        logger.info('[ECONOMY] Balance retrieved', {
            userId: targetUser.id,
            guildId,
            pouch,
            bank,
        });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'balance' }),
};
