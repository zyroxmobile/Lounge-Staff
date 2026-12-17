import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { successEmbed, buildUserErrorEmbed } from '../../utils/embeds.js';
import { getEconomyData, setEconomyData, getMaxBankCapacity, formatCurrency } from '../../utils/economy.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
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
        const amountInput = interaction.options.getString('amount');

        const userData = await getEconomyData(client, guildId, userId);
        if (!userData) {
            throw createError(
                'Failed to load economy data',
                ErrorTypes.DATABASE,
                'Failed to load your economy data. Please try again later.',
                { userId, guildId }
            );
        }

        const maxBank = getMaxBankCapacity(userData);
        let depositAmount;

        if (amountInput.toLowerCase() === 'all') {
            depositAmount = userData.wallet || 0;
        } else {
            depositAmount = parseInt(amountInput, 10);
            if (isNaN(depositAmount) || depositAmount <= 0) {
                throw createError(
                    'Invalid deposit amount',
                    ErrorTypes.VALIDATION,
                    `Please enter a valid positive number or \`all\`. You entered: \`${amountInput}\``,
                    { amountInput, userId }
                );
            }
        }

        if (depositAmount === 0) {
            throw createError(
                'Zero deposit amount',
                ErrorTypes.VALIDATION,
                'You have no Crystals in your pouch to deposit.',
                { userId, walletBalance: userData.wallet || 0 }
            );
        }

        if (depositAmount > (userData.wallet || 0)) {
            depositAmount = userData.wallet || 0;
            await interaction.followUp({
                embeds: [
                    buildUserErrorEmbed(
                        'validation',
                        `You tried to deposit more than you carry. Depositing your remaining pouch balance: **${formatCurrency(depositAmount)}**.`
                    )
                ],
                flags: MessageFlags.Ephemeral,
            });
        }

        const currentBank = userData.bank || 0;
        const availableSpace = maxBank - currentBank;

        if (availableSpace <= 0) {
            throw createError(
                'Bank is full',
                ErrorTypes.VALIDATION,
                `Your bank is currently full (Max Capacity: **${formatCurrency(maxBank)}**). Expand your vault or buy a **Crystal Ledger Bond** in \`/shop\`.`,
                { maxBank, currentBank, userId }
            );
        }

        if (depositAmount > availableSpace) {
            depositAmount = availableSpace;
            if (amountInput.toLowerCase() !== 'all') {
                await interaction.followUp({
                    embeds: [
                        buildUserErrorEmbed(
                            'validation',
                            `Your bank only had room for **${formatCurrency(depositAmount)}** (Max: **${formatCurrency(maxBank)}**). The rest stays in your pouch.`
                        )
                    ],
                    flags: MessageFlags.Ephemeral,
                });
            }
        }

        userData.wallet = (userData.wallet || 0) - depositAmount;
        userData.bank = currentBank + depositAmount;

        await setEconomyData(client, guildId, userId, userData);

        const embed = successEmbed(
            '🏦 Deposit Successful',
            `Deposited **${formatCurrency(depositAmount)}** into your bank.`
        ).addFields(
            {
                name: 'New Pouch Balance',
                value: formatCurrency(userData.wallet),
                inline: true,
            },
            {
                name: 'New Bank Balance',
                value: `${formatCurrency(userData.bank)} / ${formatCurrency(maxBank)}`,
                inline: true,
            }
        );

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'deposit' })
};
