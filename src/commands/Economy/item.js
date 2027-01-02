import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import {
    getItemDefinition,
    getItemAutocompleteChoices,
    getRarityColor,
} from '../../config/economy/itemCatalog.js';
import { getEconomyData } from '../../utils/economy.js';
import { getInventoryDetails } from '../../services/economyInventoryService.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('item')
        .setDescription('Inspect an item you own and learn its properties')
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
            const data = await getEconomyData(client, interaction.guildId, interaction.user.id);
            const ownedIds = Object.entries(data.inventory || {})
                .filter(([, quantity]) => Number(quantity) > 0)
                .map(([itemId]) => itemId);
            return interaction.respond(getItemAutocompleteChoices(focused, ownedIds));
        } catch {
            return interaction.respond([]).catch(() => {});
        }
    },

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const itemId = interaction.options.getString('item_id')?.trim().toLowerCase();
        const item = getItemDefinition(itemId);
        const details = await getInventoryDetails(client, interaction.guildId, interaction.user.id);
        const record = details[itemId];

        if (!item || !record || record.quantity <= 0) {
            throw createError(
                'Item not owned',
                ErrorTypes.USER_INPUT,
                'That item is not in your inventory. Use `/inventory` to see what you own.',
                { itemId, userId: interaction.user.id }
            );
        }

        const fields = [
            { name: 'Category', value: item.category, inline: true },
            { name: 'Rarity', value: item.rarity, inline: true },
            { name: 'Quantity Owned', value: `${record.quantity}`, inline: true },
            { name: 'Trading', value: item.sellable ? 'Sellable when the selling system is released' : 'Not currently sellable', inline: true },
            { name: 'Transferability', value: item.tradeable ? 'Tradeable by future approved systems' : 'Bound to the owner', inline: true },
        ];

        if (item.baseValue !== null && item.baseValue !== undefined && item.sellable) {
            fields.push({
                name: 'Base Market Value',
                value: `${item.baseValue.toLocaleString()} Crystals`,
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

        if (item.equipmentSlot) {
            const equipped = record.itemState?.equipped === true;
            const durability = record.itemState?.durability;
            fields.push(
                {
                    name: 'Equipment Slot',
                    value: item.equipmentSlot,
                    inline: true,
                },
                {
                    name: 'Equipment Status',
                    value: equipped ? 'Equipped' : 'Unequipped',
                    inline: true,
                },
                {
                    name: 'Durability',
                    value: durability === null || durability === undefined
                        ? 'Unlimited'
                        : `${durability}/${item.durability}`,
                    inline: true,
                },
            );
        }

        if (item.effect) {
            fields.push({
                name: 'Effect',
                value: `\`${JSON.stringify(item.effect)}\``.slice(0, 1024),
                inline: false,
            });
        }

        const embed = createEmbed({
            title: `${item.emoji} ${item.name}`,
            description: item.description,
            color: getRarityColor(item.rarity),
            fields,
        }).setFooter({ text: `Item ID: ${item.id} • Use /use to equip supported tools` });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'item' }),
};
