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

const CATEGORY_ORDER = [
    ['equipment', '🧰 Equipment'],
    ['consumables', '🧪 Consumables'],
    ['materials', '🪵 Materials'],
    ['collectibles', '🏆 Collectibles'],
    ['special', '✨ Special'],
];

export default {
    data: new SlashCommandBuilder()
        .setName('inventory')
        .setDescription('View your equipment, materials, collectibles, consumables and upgrades'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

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

        const inventory = userData.inventory || {};
        const definitions = new Map(
            itemCatalog.map((item) => [item.id, item])
        );

        const owned = Object.entries(inventory)
            .filter(([, quantity]) => Number(quantity) > 0)
            .map(([itemId, quantity]) => ({
                item: definitions.get(itemId),
                itemId,
                quantity: Number(quantity),
            }))
            .filter((entry) => entry.item)
            .sort((a, b) =>
                a.item.name.localeCompare(b.item.name)
            );

        const sections = [];

        for (const [category, heading] of CATEGORY_ORDER) {
            const entries = owned.filter(
                (entry) => entry.item.category === category
            );

            if (!entries.length) continue;

            sections.push(
                `**${heading}**\n` +
                entries.map(({ item, quantity }) =>
                    `${item.emoji} **${item.name}** ×${quantity} · ${item.rarity}`
                ).join('\n')
            );
        }

        const upgradeEntries = Object.entries(
            userData.upgrades || {}
        ).filter(([, active]) => Boolean(active));

        if (upgradeEntries.length) {
            const upgradeLines = upgradeEntries.map(([itemId]) => {
                const item = definitions.get(itemId);
                return `✨ **${item?.name || itemId}** · Active`;
            });

            sections.push(
                `**✨ Active Upgrades**\n${upgradeLines.join('\n')}`
            );
        }

        let description = sections.length
            ? sections.join('\n\n')
            : 'Your inventory is empty. Start exploring with `/search` or `/dig`, or browse `/shop` for equipment.';

        if (description.length > 3800) {
            description =
                `${description.slice(0, 3700)}\n\n` +
                '*Inventory display shortened. Use `/item` to inspect a specific item.*';
        }

        logger.info('[ECONOMY] Inventory retrieved', {
            userId: interaction.user.id,
            guildId: interaction.guildId,
            itemCount: owned.length,
            upgradeCount: upgradeEntries.length,
        });

        const embed = createEmbed({
            title: `🎒 ${interaction.user.username}'s Inventory`,
            description,
        }).addFields(
            {
                name: 'Owned Item Types',
                value: `${owned.length}`,
                inline: true,
            },
            {
                name: 'Pouch Balance',
                value: formatCurrency(userData.pouchBalance),
                inline: true,
            }
        ).setThumbnail(interaction.user.displayAvatarURL());

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
        });
    }, { command: 'inventory' }),
};
