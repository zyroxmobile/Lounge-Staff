import { SlashCommandBuilder } from 'discord.js';
import { createEmbed, successEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import { transferPouch } from '../../services/economyTransactionService.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('pay')
        .setDescription('Transfer Crystals from your pouch to another member')
        .addUserOption(option =>
            option
                .setName('user')
                .setDescription('Member to send Crystals to')
                .setRequired(true)
        )
        .addIntegerOption(option =>
            option
                .setName('amount')
                .setDescription('Amount of Crystals to send')
                .setRequired(true)
                .setMinValue(1)
        ),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const senderId = interaction.user.id;
        const receiver = interaction.options.getUser('user');
        const amount = interaction.options.getInteger('amount');
        const guildId = interaction.guildId;

        if (receiver.bot) {
            throw createError(
                'Cannot pay bot',
                ErrorTypes.VALIDATION,
                'You cannot send Crystals to a bot.'
            );
        }

        if (receiver.id === senderId) {
            throw createError(
                'Cannot pay self',
                ErrorTypes.VALIDATION,
                'You cannot send Crystals to yourself.'
            );
        }

        const result = await transferPouch(client, {
            guildId,
            fromUserId: senderId,
            toUserId: receiver.id,
            amount,
            description: `Crystal transfer to ${receiver.id}`,
            idempotencyKey: `pay:${interaction.id}`,
        });

        const senderBalance = result.senderBalances?.pouchBalance;

        const embed = successEmbed(
            '💎 Transfer Complete',
            `You sent **${formatCurrency(amount)}** to **${receiver.username}**!`
        ).addFields(
            {
                name: 'Amount Sent',
                value: formatCurrency(amount),
                inline: true,
            },
            {
                name: 'Your New Pouch',
                value: formatCurrency(senderBalance),
                inline: true,
            }
        ).setFooter({
            text: `Sent to ${receiver.tag}`,
            iconURL: receiver.displayAvatarURL(),
        });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
        });

        try {
            const receiverEmbed = createEmbed({
                title: '◈ Incoming Crystal Transfer',
                description: `**${interaction.user.username}** sent you **${formatCurrency(amount)}**.`,
            }).addFields({
                name: 'Your New Pouch',
                value: formatCurrency(result.receiverBalances.pouchBalance),
                inline: true,
            });

            await receiver.send({
                embeds: [receiverEmbed],
            });
        } catch (error) {
            logger.warn(`Could not DM user ${receiver.id}: ${error.message}`);
        }
    }, { command: 'pay' }),
};
