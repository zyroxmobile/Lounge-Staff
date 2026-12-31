import { SlashCommandBuilder } from 'discord.js';
import { successEmbed, warningEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import { botConfig } from '../../config/bot.js';
import { changeBalance } from '../../services/economyTransactionService.js';
import { consumeEconomyCooldown } from '../../services/economyCooldownService.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const COOLDOWN = 30 * 60 * 1000;
const MIN_WIN = Number(botConfig?.economy?.begMin) || 50;
const MAX_WIN = Number(botConfig?.economy?.begMax) || 220;
const SUCCESS_CHANCE = 0.7;

export default {
    data: new SlashCommandBuilder()
        .setName('beg')
        .setDescription('Ask members around the lounge for spare Crystals'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const userId = interaction.user.id;
        const guildId = interaction.guildId;

        const cooldown = await consumeEconomyCooldown(
            client,
            guildId,
            userId,
            'beg',
            COOLDOWN
        );

        if (!cooldown.allowed) {
            const minutes = Math.floor(cooldown.remainingMs / 60000);
            const seconds = Math.floor(
                (cooldown.remainingMs % 60000) / 1000
            );

            const timeMessage = minutes > 0
                ? `${minutes}m ${seconds}s`
                : `${seconds}s`;

            throw createError(
                'Beg cooldown active',
                ErrorTypes.RATE_LIMIT,
                `Give people a break! Try again in **${timeMessage}**.`,
                {
                    remainingTime: cooldown.remainingMs,
                    cooldownType: 'beg',
                }
            );
        }

        const success = Math.random() < SUCCESS_CHANCE;
        let replyEmbed;

        if (success) {
            const amountWon = Math.floor(
                Math.random() * (MAX_WIN - MIN_WIN + 1)
            ) + MIN_WIN;

            const result = await changeBalance(client, {
                guildId,
                userId,
                amount: amountWon,
                balanceType: 'pouch',
                direction: 'add',
                transactionType: 'beg_reward',
                description: 'Successful beg activity reward',
                idempotencyKey: `beg:${interaction.id}`,
            });

            const newWallet = result.balances?.pouchBalance;

            const successMessages = [
                `A generous lounge regular tosses **${formatCurrency(amountWon)}** into your pouch.`,
                `You found **${formatCurrency(amountWon)}** dropped near the tournament stage!`,
                `Someone felt bad for you and slipped you **${formatCurrency(amountWon)}**.`,
                `A night-shift crew member shared **${formatCurrency(amountWon)}** with you.`,
            ];

            replyEmbed = successEmbed(
                '◈ Spare Crystals Found',
                successMessages[
                    Math.floor(Math.random() * successMessages.length)
                ]
            ).addFields({
                name: 'New Pouch Balance',
                value: formatCurrency(newWallet),
                inline: true,
            });
        } else {
            const failMessages = [
                'Security told you to move along before you collected anything.',
                'Everyone was mid-match and ignored you.',
                'A stray cat swatted your pouch and walked away.',
                'You tried asking around, then decided to head back to work.',
            ];

            replyEmbed = warningEmbed(
                'Nothing This Time',
                failMessages[
                    Math.floor(Math.random() * failMessages.length)
                ]
            );
        }

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [replyEmbed],
        });
    }, { command: 'beg' }),
};
