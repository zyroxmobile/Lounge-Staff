import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { getEconomyData } from '../../utils/economy.js';

import {
    getItemDefinition,
    getItemAutocompleteChoices,
    getRarityColor,
} from '../../config/economy/itemCatalog.js';

import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';

import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('item')
        .setDescription('Inspect an item you own and learn what it does')
        .addStringOption(option =>
            option
                .setName('item_id')
                .setDescription('Choose an item from your inventory')
                .setRequired(true)
                .setAutocomplete(true)
        ),

    async autocomplete(interaction, client) {
        try {
            const focused = interaction.options.getFocused();

            const data = await getEconomyData(
                client,
                interaction.guildId,
                interaction.user.id
            );

            const ownedIds = Object.entries(data.inventory || {})
                .filter(([, quantity]) => Number(quantity) > 0)
                .map(([itemId]) => itemId);

            return interaction.respond(
                getItemAutocompleteChoices(focused, ownedIds)
            );
        } catch {
            return interaction.respond([]).catch(() => {});
        }
    },

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const itemId = interaction.options
            .getString('item_id')
            ?.trim()
            .toLowerCase();

        const item = getItemDefinition(itemId);

        const data = await getEconomyData(
            client,
            interaction.guildId,
            interaction.user.id
        );

        const quantity = Number(data.inventory?.[itemId]) || 0;

        if (!item || quantity <= 0) {
            throw createError(
                'Item not owned',
                ErrorTypes.USER_INPUT,
                'That item is not in your inventory. Use `/inventory` to see what you own.',
                {
                    itemId,
                    userId: interaction.user.id,
                }
            );
        }

        const fields = [
            {
                name: 'Category',
                value: item.category,
                inline: true,
            },
            {
                name: 'Rarity',
                value: item.rarity,
                inline: true,
            },
            {
                name: 'Quantity Owned',
                value: `${quantity}`,
                inline: true,
            },
        ];

        if (item.sellable) {
            fields.push({
                name: 'Base Market Value',
                value: `${item.baseValue.toLocaleString()} Crystals`,
                inline: true,
            });
        } else {
            fields.push({
                name: 'Trading',
                value: 'Not currently sellable',
                inline: true,
            });
        }

        if (item.shopPrice) {
            fields.push({
                name: 'Shop Price',
                value: `${item.shopPrice.toLocaleString()} Crystals`,
                inline: true,
            });
        }

        const embed = createEmbed({
            title: `${item.emoji} ${item.name}`,
            description: item.description,
            color: getRarityColor(item.rarity),
            fields,
            footer: {
                text: `Item ID: ${item.id}`,
            },
        });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
        });
    }, { command: 'item' }),
};
