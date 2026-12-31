import { SlashCommandBuilder } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import { getOrCreateEconomyAccount } from '../../services/economyAccountService.js';
import { withdrawFunds } from '../../services/economyTransactionService.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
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

        const account = await getOrCreateEconomyAccount(
            client,
            guildId,
            userId
        );

        if (account.bankBalance <= 0) {
            throw createError(
                'Empty bank account',
                ErrorTypes.VALIDATION,
                'Your bank account has no Crystals to withdraw.',
                {
                    userId,
                    bankBalance: account.bankBalance,
                }
            );
        }

        const withdrawAmount = Math.min(
            amountInput,
            account.bankBalance
        );

        const transaction = await withdrawFunds(
            client,
            guildId,
            userId,
            withdrawAmount,
            `withdraw:${interaction.id}`
        );
        const updatedAccount = {
            pouchBalance: transaction.balances.pouchBalance,
            bankBalance: transaction.balances.bankBalance,
        };

        const embed = successEmbed(
            '💸 Withdrawal Successful',
            `Withdrew **${formatCurrency(withdrawAmount)}** from your bank to your pouch.`
        ).addFields(
            {
                name: 'New Pouch Balance',
                value: formatCurrency(updatedAccount.pouchBalance),
                inline: true,
            },
            {
                name: 'New Bank Balance',
                value: formatCurrency(updatedAccount.bankBalance),
                inline: true,
            }
        );

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'withdraw' }),
};
