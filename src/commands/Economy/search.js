import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType,
    MessageFlags,
    SlashCommandBuilder,
} from 'discord.js';

import { createEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';

import {
    getItemDefinition,
    getRarityColor,
} from '../../config/economy/itemCatalog.js';

import { applyEconomyOutcome } from '../../services/economyItemService.js';

import {
    createError,
    ErrorTypes,
    withErrorHandling,
} from '../../utils/errorHandler.js';

import { InteractionHelper } from '../../utils/interactionHelper.js';

const COOLDOWN_MS = 15 * 1000;

const LOCATIONS = {
    forest: {
        label: 'Whispering Forest',
        emoji: '🌲',
        items: ['mossy_seed', 'old_coin', 'lost_badge'],
        minCrystals: 1800,
        maxCrystals: 4200,
    },
    village: {
        label: 'Old Lounge Village',
        emoji: '🏘️',
        items: ['old_coin', 'lost_badge', 'polished_shard'],
        minCrystals: 2200,
        maxCrystals: 5200,
    },
    cave: {
        label: 'Crystal Cave',
        emoji: '🪨',
        items: [
            'stone_fragment',
            'raw_quartz',
            'fossil_fragment',
            'ancient_token',
        ],
        minCrystals: 3000,
        maxCrystals: 8000,
    },
};

function randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

export default {
    data: new SlashCommandBuilder()
        .setName('search')
        .setDescription('Explore one of three locations for Crystals and discoveries'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(
            interaction,
            { flags: MessageFlags.Ephemeral }
        );

        if (!deferred) return;

        const prefix = `lounge_search_${interaction.id}_`;

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`${prefix}forest`)
                .setLabel('Forest')
                .setEmoji('🌲')
                .setStyle(ButtonStyle.Success),

            new ButtonBuilder()
                .setCustomId(`${prefix}village`)
                .setLabel('Village')
                .setEmoji('🏘️')
                .setStyle(ButtonStyle.Primary),

            new ButtonBuilder()
                .setCustomId(`${prefix}cave`)
                .setLabel('Cave')
                .setEmoji('🪨')
                .setStyle(ButtonStyle.Secondary)
        );

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [
                createEmbed({
                    title: '🧭 Choose an Exploration Location',
                    description:
                        'Pick one location to search. Each area has its own discoveries and reward profile. Only you can claim this search.',
                    color: 'info',
                }),
            ],
            components: [row],
        });

        const message = await interaction.fetchReply();

        const collector = message.createMessageComponentCollector({
            componentType: ComponentType.Button,
            time: 45_000,
            max: 1,
            filter: (button) =>
                button.user.id === interaction.user.id &&
                button.customId.startsWith(prefix),
        });

        collector.on('collect', async (buttonInteraction) => {
            await buttonInteraction.deferUpdate().catch(() => {});

            const locationKey =
                buttonInteraction.customId.slice(prefix.length);

            const location = LOCATIONS[locationKey];

            if (!location) {
                await InteractionHelper.safeEditReply(interaction, {
                    embeds: [
                        createEmbed({
                            title: 'Search Expired',
                            description:
                                'That exploration choice is no longer valid.',
                            color: 'warning',
                        }),
                    ],
                    components: [],
                });
                return;
            }

            try {
                const now = Date.now();
                const noFind = Math.random() < 0.12;

                const itemId = noFind
                    ? null
                    : location.items[
                        Math.floor(Math.random() * location.items.length)
                    ];

                const currencyAmount = noFind
                    ? 0
                    : randomInt(location.minCrystals, location.maxCrystals);

                const outcome = await applyEconomyOutcome(client, {
                    guildId: interaction.guildId,
                    userId: interaction.user.id,
                    idempotencyKey: `search:${interaction.id}`,
                    transactionType: 'search_reward',
                    description: `Search at ${location.label}`,
                    currencyAmount,

                    metadataUpdater: (current) => {
                        const cooldowns = { ...(current.cooldowns || {}) };

                        const remaining =
                            (Number(cooldowns.search) || 0) +
                            COOLDOWN_MS -
                            now;

                        if (remaining > 0) {
                            throw createError(
                                'Search cooldown active',
                                ErrorTypes.RATE_LIMIT,
                                `You need to rest before searching again. Try again in **${Math.ceil(remaining / 1000)} seconds**.`,
                                {
                                    remaining,
                                    cooldownType: 'search',
                                }
                            );
                        }

                        const inventory = { ...(current.inventory || {}) };

                        if (itemId) {
                            inventory[itemId] =
                                (Number(inventory[itemId]) || 0) + 1;
                        }

                        const item = itemId
                            ? getItemDefinition(itemId)
                            : null;

                        const receipt = {
                            location: location.label,
                            locationEmoji: location.emoji,
                            foundNothing: noFind,
                            itemId,
                            itemName: item?.name || null,
                            itemEmoji: item?.emoji || null,
                            rarity: item?.rarity || null,
                            currencyAmount,
                            completedAt: now,
                        };

                        return {
                            metadata: {
                                ...current,
                                inventory,
                                cooldowns: {
                                    ...cooldowns,
                                    search: now,
                                },
                                lastSearchReceipt: receipt,
                            },
                            result: receipt,
                        };
                    },
                });

                const result = outcome.result || {};

                const messageText = result.foundNothing
                    ? `You searched the **${result.location || location.label}**, but found nothing useful this time.`
                    : `You searched the **${result.location || location.label}** and found **${formatCurrency(result.currencyAmount || 0)}**` +
                      (result.itemName
                          ? ` plus **${result.itemEmoji} ${result.itemName}**.`
                          : '.');

                const color = result.rarity
                    ? getRarityColor(result.rarity)
                    : result.foundNothing
                        ? 'warning'
                        : 'success';

                const embed = createEmbed({
                    title: outcome.duplicate
                        ? '🧭 Search Already Recorded'
                        : `${result.locationEmoji || location.emoji} Search Complete`,
                    description:
                        `${messageText}` +
                        (outcome.duplicate
                            ? '\n\nThis interaction was already processed.'
                            : ''),
                    color,
                }).addFields({
                    name: 'Pouch Balance',
                    value: formatCurrency(outcome.balances.pouchBalance),
                    inline: true,
                });

                await InteractionHelper.safeEditReply(interaction, {
                    embeds: [embed],
                    components: [],
                });
            } catch (error) {
                await InteractionHelper.safeEditReply(interaction, {
                    embeds: [
                        createEmbed({
                            title: 'Search Could Not Be Completed',
                            description:
                                error.userMessage ||
                                'The search failed. Your account was not charged.',
                            color: 'warning',
                        }),
                    ],
                    components: [],
                });
            }
        });

        collector.on('end', async (collected, reason) => {
            if (reason === 'time' && collected.size === 0) {
                await InteractionHelper.safeEditReply(interaction, {
                    embeds: [
                        createEmbed({
                            title: 'Exploration Choice Expired',
                            description:
                                'Your search session expired without a location being selected.',
                            color: 'warning',
                        }),
                    ],
                    components: [],
                });
            }
        });
    }, { command: 'search' }),
};
