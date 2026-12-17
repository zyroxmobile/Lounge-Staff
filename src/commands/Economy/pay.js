import { SlashCommandBuilder } from 'discord.js';
import { createEmbed, successEmbed } from '../../utils/embeds.js';
import { getEconomyData, formatCurrency } from '../../utils/economy.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import EconomyService from '../../services/economyService.js';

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
            throw createError('Cannot pay bot', ErrorTypes.VALIDATION, 'You cannot send Crystals to a bot.');
        }

        if (receiver.id === senderId) {
            throw createError('Cannot pay self', ErrorTypes.VALIDATION, 'You cannot send Crystals to yourself.');
        }

        await EconomyService.transferMoney(client, guildId, senderId, receiver.id, amount);

        const [updatedSenderData, updatedReceiverData] = await Promise.all([
            getEconomyData(client, guildId, senderId),
            getEconomyData(client, guildId, receiver.id)
        ]);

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
                value: formatCurrency(updatedSenderData.wallet || 0),
                inline: true,
            }
        ).setFooter({
            text: `Sent to ${receiver.tag}`,
            iconURL: receiver.displayAvatarURL(),
        });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });

        try {
            const receiverEmbed = createEmbed({
                title: '◈ Incoming Crystal Transfer',
                description: `**${interaction.user.username}** sent you **${formatCurrency(amount)}**.`
            }).addFields({
                name: 'Your New Pouch',
                value: formatCurrency(updatedReceiverData.wallet || 0),
                inline: true,
            });
            await receiver.send({ embeds: [receiverEmbed] });
        } catch (e) {
            logger.warn(`Could not DM user ${receiver.id}: ${e.message}`);
        }
    }, { command: 'pay' })
};
