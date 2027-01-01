import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import {
    getEconomyData,
    formatCurrency,
} from '../../utils/economy.js';
import { itemCatalog } from '../../config/economy/itemCatalog.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const PAGE_SIZE = 8;

const CATEGORY_LABELS = {
    all: 'All Items',
    equipment: 'Equipment',
    consumables: 'Consumables',
    materials: 'Materials',
    collectibles: 'Collectibles',
    special: 'Special',
};

const RARITY_ORDER = {
    common: 1,
    uncommon: 2,
    rare: 3,
    epic: 4,
    legendary: 5,
    mythic: 6,
};

function normalizeOwnedItems(inventory) {
    const definitions = new Map(itemCatalog.map((item) => [item.id, item]));

    return Object.entries(inventory || {})
        .map(([itemId, quantity]) => {
            const item = definitions.get(itemId);
            const safeQuantity = Number(quantity);

            if (!Number.isSafeInteger(safeQuantity) || safeQuantity <= 0) {
                return null;
            }

            return {
                itemId,
                item,
                quantity: safeQuantity,
            };
        })
        .filter(Boolean);
}

function sortItems(items, sortBy) {
    const sorted = [...items];

    if (sortBy === 'quantity') {
        return sorted.sort((a, b) =>
            b.quantity - a.quantity ||
            (a.item?.name || a.itemId).localeCompare(b.item?.name || b.itemId)
        );
    }

    if (sortBy === 'rarity') {
        return sorted.sort((a, b) =>
            (RARITY_ORDER[b.item?.rarity] || 0) -
            (RARITY_ORDER[a.item?.rarity] || 0) ||
            (a.item?.name || a.itemId).localeCompare(b.item?.name || b.itemId)
        );
    }

    return sorted.sort((a, b) =>
        (a.item?.name || a.itemId).localeCompare(b.item?.name || b.itemId)
    );
}

export default {
    data: new SlashCommandBuilder()
        .setName('inventory')
        .setDescription('View and organize your equipment, materials, collectibles and consumables')
        .addStringOption(option =>
            option
                .setName('category')
                .setDescription('Filter your inventory by category')
                .setRequired(false)
                .addChoices(
                    { name: 'All Items', value: 'all' },
                    { name: 'Equipment', value: 'equipment' },
                    { name: 'Consumables', value: 'consumables' },
                    { name: 'Materials', value: 'materials' },
                    { name: 'Collectibles', value: 'collectibles' },
                    { name: 'Special', value: 'special' },
                )
        )
        .addStringOption(option =>
            option
                .setName('sort')
                .setDescription('Choose how your items are organized')
                .setRequired(false)
                .addChoices(
                    { name: 'Name', value: 'name' },
                    { name: 'Quantity', value: 'quantity' },
                    { name: 'Rarity', value: 'rarity' },
                )
        )
        .addIntegerOption(option =>
            option
                .setName('page')
                .setDescription('Inventory page number')
                .setRequired(false)
                .setMinValue(1)
        ),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const category = interaction.options.getString('category') || 'all';
        const sortBy = interaction.options.getString('sort') || 'name';
        const requestedPage = interaction.options.getInteger('page') || 1;

        const userData = await getEconomyData(
            client,
            interaction.guildId,
            interaction.user.id
        );

        if (!userData) {
            throw createError(
                'Inventory unavailable',
                ErrorTypes.DATABASE,
                'Your inventory could not be loaded. Please try again.'
            );
        }

        let owned = normalizeOwnedItems(userData.inventory);

        if (category !== 'all') {
            owned = owned.filter((entry) => entry.item?.category === category);
        }

        owned = sortItems(owned, sortBy);

        const totalItems = owned.length;
        const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
        const page = Math.min(requestedPage, totalPages);
        const start = (page - 1) * PAGE_SIZE;
        const pageItems = owned.slice(start, start + PAGE_SIZE);

        const itemLines = pageItems.map(({ item, itemId, quantity }) => {
            if (!item) {
                return `📦 **${itemId}** ×${quantity}\nLegacy item definition pending catalog review.`;
            }

            return `${item.emoji} **${item.name}** ×${quantity} · ${item.rarity}`;
        });

        const upgradeLines = Object.entries(userData.upgrades || {})
            .filter(([, active]) => Boolean(active))
            .map(([itemId]) => {
                const item = itemCatalog.find((entry) => entry.id === itemId);
                return `✨ **${item?.name || itemId}** · Active`;
            });

        const description = itemLines.length
            ? itemLines.join('\n\n')
            : category === 'all'
                ? 'Your inventory is empty. Start exploring with `/search` or `/dig`, or browse `/shop` for equipment.'
                : `You do not currently own any **${CATEGORY_LABELS[category] || 'items'}**.`;

        const embed = createEmbed({
            title: `🎒 ${interaction.user.username}'s Inventory`,
            description,
        }).addFields(
            {
                name: 'Category',
                value: CATEGORY_LABELS[category] || 'All Items',
                inline: true,
            },
            {
                name: 'Owned Item Stacks',
                value: `${totalItems}`,
                inline: true,
            },
            {
                name: 'Page',
                value: `${page}/${totalPages}`,
                inline: true,
            },
            {
                name: 'Pouch Balance',
                value: formatCurrency(userData.pouchBalance),
                inline: true,
            },
        );

        if (upgradeLines.length && category === 'all') {
            embed.addFields({
                name: 'Active Upgrades',
                value: upgradeLines.join('\n').slice(0, 1024),
                inline: false,
            });
        }

        embed.setThumbnail(interaction.user.displayAvatarURL());
        embed.setFooter({
            text: `Sorted by ${sortBy} • Use /item to inspect an owned item`,
        });

        logger.info('[ECONOMY] Inventory retrieved', {
            userId: interaction.user.id,
            guildId: interaction.guildId,
            itemCount: totalItems,
            page,
            category,
            sortBy,
        });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
        });
    }, { command: 'inventory' }),
};
