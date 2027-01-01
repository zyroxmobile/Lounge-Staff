import { SlashCommandBuilder } from 'discord.js';
import { successEmbed, warningEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import { botConfig } from '../../config/bot.js';
import { applyEconomyOutcome } from '../../services/economyItemService.js';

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

const SUCCESS_MESSAGES = [
    'A generous lounge regular tosses **{amount}** into your pouch.',
    'You found **{amount}** dropped near the tournament stage!',
    'A night-shift crew member shared **{amount}** with you.',
];

const FAILURE_MESSAGES = [
    'Security politely asked you to move along.',
    'Everyone was mid-match and ignored you.',
    'You tried asking around, then decided to head back to the lounge.',
];

export default {
    data: new SlashCommandBuilder()
        .setName('beg')
        .setDescription('Ask members around the lounge for spare Crystals'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const now = Date.now();
        const success = Math.random() < SUCCESS_CHANCE;

        const amount = success
            ? Math.floor(Math.random() * (MAX_WIN - MIN_WIN + 1)) + MIN_WIN
            : 0;

        const outcome = await applyEconomyOutcome(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            idempotencyKey: `beg:${interaction.id}`,
            transactionType: success ? 'beg_reward' : 'beg_attempt',
            description: success
                ? 'Successful beg activity reward'
                : 'Beg activity with no reward',
            currencyAmount: amount,

            metadataUpdater: (current) => {
                const cooldowns = { ...(current.cooldowns || {}) };

                const lastBeg = Number(cooldowns.beg) || 0;
                const remaining = lastBeg + COOLDOWN - now;

                if (remaining > 0) {
                    throw createError(
                        'Beg cooldown active',
                        ErrorTypes.RATE_LIMIT,
                        `Give people a break! Try again in **${Math.ceil(remaining / 60000)} minute(s)**.`,
                        {
                            remaining,
                            cooldownType: 'beg',
                        }
                    );
                }

                const receipt = {
                    success,
                    amount,
                    message: success
                        ? SUCCESS_MESSAGES[
                            Math.floor(Math.random() * SUCCESS_MESSAGES.length)
                        ]
                        : FAILURE_MESSAGES[
                            Math.floor(Math.random() * FAILURE_MESSAGES.length)
                        ],
                    completedAt: now,
                };

                return {
                    metadata: {
                        ...current,
                        cooldowns: {
                            ...cooldowns,
                            beg: now,
                        },
                        lastBegReceipt: receipt,
                    },
                    result: receipt,
                };
            },
        });

        const receipt = outcome.result || {
            success,
            amount,
        };

        const embed = receipt.success
            ? successEmbed(
                outcome.duplicate
                    ? '◈ Beg Already Processed'
                    : '◈ Spare Crystals Found',
                `${String(receipt.message || 'A generous member helped you.').replace(
                    '{amount}',
                    formatCurrency(receipt.amount || 0)
                )}${outcome.duplicate ? '\n\nThis interaction was already processed.' : ''}`
            ).addFields({
                name: 'New Pouch Balance',
                value: formatCurrency(outcome.balances.pouchBalance),
                inline: true,
            })
            : warningEmbed(
                outcome.duplicate
                    ? 'Nothing This Time'
                    : 'No One Could Help',
                `${receipt.message || 'You did not receive any Crystals this time.'}${outcome.duplicate ? '\n\nThis interaction was already processed.' : ''}`
            );

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
        });
    }, { command: 'beg' }),
};
