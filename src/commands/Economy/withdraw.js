import { SlashCommandBuilder } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { getEconomyData, setEconomyData, formatCurrency } from '../../utils/economy.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('withdraw')
        .setDescription('Withdraw Crystals from your bank into your pouch')
        .addIntegerOption(option =>
            option
                .setName('amount')
                .setDescription('Amount of Crystals to withdraw')
                .setRequired(true)
                .setMinValue(1)
        ),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const userId = interaction.user.id;
        const guildId = interaction.guildId;
        const amountInput = interaction.options.getInteger('amount');

        const userData = await getEconomyData(client, guildId, userId);
        if (!userData) {
            throw createError(
                'Failed to load economy data',
                ErrorTypes.DATABASE,
                'Failed to load your economy data. Please try again later.',
                { userId, guildId }
            );
        }

        const currentBank = userData.bank || 0;
        if (currentBank <= 0) {
            throw createError(
                'Empty bank account',
                ErrorTypes.VALIDATION,
                'Your bank account has no Crystals to withdraw.',
                { userId, bankBalance: currentBank }
            );
        }

        const withdrawAmount = Math.min(amountInput, currentBank);

        userData.wallet = (userData.wallet || 0) + withdrawAmount;
        userData.bank = currentBank - withdrawAmount;

        await setEconomyData(client, guildId, userId, userData);

        const embed = successEmbed(
            '💸 Withdrawal Successful',
            `Withdrew **${formatCurrency(withdrawAmount)}** from your bank to your pouch.`
        ).addFields(
            {
                name: 'New Pouch Balance',
                value: formatCurrency(userData.wallet),
                inline: true,
            },
            {
                name: 'New Bank Balance',
                value: formatCurrency(userData.bank),
                inline: true,
            }
        );

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'withdraw' })
};
