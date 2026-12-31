import { SlashCommandBuilder } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import {
    getEconomyData,
    getMaxBankCapacity,
    formatCurrency,
} from '../../utils/economy.js';
import { getOrCreateEconomyAccount } from '../../services/economyAccountService.js';
import { depositFunds } from '../../services/economyTransactionService.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('deposit')
        .setDescription('Deposit Crystals from your pouch into your bank')
        .addStringOption(option =>
            option
                .setName('amount')
                .setDescription('Amount to deposit (number or "all")')
                .setRequired(true)
        ),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const userId = interaction.user.id;
        const guildId = interaction.guildId;
        const amountInput = interaction.options.getString('amount').trim();

        const [account, userData] = await Promise.all([
            getOrCreateEconomyAccount(client, guildId, userId),
            getEconomyData(client, guildId, userId),
        ]);

        const maxBank = getMaxBankCapacity(userData);
        const availableSpace = Math.max(0, maxBank - account.bankBalance);

        if (availableSpace <= 0) {
            throw createError(
                'Bank is full',
                ErrorTypes.VALIDATION,
                `Your bank is currently full (Max Capacity: **${formatCurrency(maxBank)}**). Expand your vault or buy a **Crystal Ledger Bond** in \`/shop\`.`,
                {
                    maxBank,
                    currentBank: account.bankBalance,
                    userId,
                }
            );
        }

        let requestedAmount;

        if (amountInput.toLowerCase() === 'all') {
            requestedAmount = account.pouchBalance;
        } else {
            if (!/^\d+$/.test(amountInput)) {
                throw createError(
                    'Invalid deposit amount',
                    ErrorTypes.VALIDATION,
                    `Please enter a valid positive whole number or \`all\`. You entered: \`${amountInput}\``,
                    { amountInput, userId }
                );
            }

            requestedAmount = Number(amountInput);

            if (!Number.isSafeInteger(requestedAmount) || requestedAmount <= 0) {
                throw createError(
                    'Invalid deposit amount',
                    ErrorTypes.VALIDATION,
                    'Please enter a valid positive whole-number amount.',
                    { amountInput, userId }
                );
            }
        }

        if (account.pouchBalance <= 0) {
            throw createError(
                'Empty pouch',
                ErrorTypes.VALIDATION,
                'You have no Crystals in your pouch to deposit.',
                { userId, pouchBalance: account.pouchBalance }
            );
        }

        const depositAmount = Math.min(
            requestedAmount,
            account.pouchBalance,
            availableSpace
        );

        if (!Number.isSafeInteger(depositAmount) || depositAmount <= 0) {
            throw createError(
                'Invalid deposit amount',
                ErrorTypes.VALIDATION,
                'There is no available amount to deposit.'
            );
        }

        const transaction = await depositFunds(
            client,
            guildId,
            userId,
            depositAmount,
            `deposit:${interaction.id}`,
            maxBank
        );
        const updatedAccount = {
            pouchBalance: transaction.balances.pouchBalance,
            bankBalance: transaction.balances.bankBalance,
        };

        const embed = successEmbed(
            '🏦 Deposit Successful',
            `Deposited **${formatCurrency(depositAmount)}** into your bank.`
        ).addFields(
            {
                name: 'New Pouch Balance',
                value: formatCurrency(updatedAccount.pouchBalance),
                inline: true,
            },
            {
                name: 'New Bank Balance',
                value: `${formatCurrency(updatedAccount.bankBalance)} / ${formatCurrency(maxBank)}`,
                inline: true,
            }
        );

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'deposit' }),
};
