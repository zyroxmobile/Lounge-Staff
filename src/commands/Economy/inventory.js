import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { shopItems } from '../../config/shop/items.js';
import { getEconomyData } from '../../utils/economy.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const FISH_ITEMS = {
    fish_bass: { name: 'Bass', emoji: '🐟' },
    fish_salmon: { name: 'Salmon', emoji: '🐟' },
    fish_trout: { name: 'Trout', emoji: '🐟' },
    fish_tuna: { name: 'Tuna', emoji: '🐠' },
    fish_swordfish: { name: 'Swordfish', emoji: '🐠' },
    fish_octopus: { name: 'Octopus', emoji: '🐙' },
    fish_lobster: { name: 'Lobster', emoji: '🦞' },
    fish_shark: { name: 'Shark', emoji: '🦈' },
    fish_whale: { name: 'Whale', emoji: '🐋' },
};

export default {
    data: new SlashCommandBuilder()
        .setName('inventory')
        .setDescription('View your Crystal tools, consumables, fish, and active upgrades'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const userData = await getEconomyData(client, interaction.guildId, interaction.user.id);
        if (!userData) {
            throw createError('Failed to load economy inventory', ErrorTypes.DATABASE, 'Failed to load your inventory. Please try again later.');
        }

        const inventory = userData.inventory || {};
        const upgrades = userData.upgrades || {};
        const itemLines = Object.entries(inventory)
            .filter(([itemId, quantity]) => Number(quantity) > 0 && (shopItems.some(item => item.id === itemId) || FISH_ITEMS[itemId]))
            .map(([itemId, quantity]) => {
                const item = shopItems.find(entry => entry.id === itemId);
                const fish = FISH_ITEMS[itemId];
                const name = item?.name || fish?.name || itemId;
                const emoji = item?.emoji || fish?.emoji || '🎒';
                return `• ${emoji} **${name}** (\`${itemId}\`): **${Number(quantity)}x**`;
            });

        const upgradeLines = Object.entries(upgrades)
            .filter(([, active]) => Boolean(active))
            .map(([itemId]) => {
                const item = shopItems.find(entry => entry.id === itemId);
                return `• **${item?.name || itemId}** (Active)`;
            });

        const sections = [];
        if (itemLines.length) sections.push(`**Items, Tools & Fish**\n${itemLines.join('\n')}`);
        if (upgradeLines.length) sections.push(`**Active Upgrades**\n${upgradeLines.join('\n')}`);
        const description = sections.length
            ? sections.join('\n\n')
            : 'Your inventory is currently empty. Visit `/shop` to browse available tools and supplies.';

        logger.info('[ECONOMY] Inventory retrieved', {
            userId: interaction.user.id,
            guildId: interaction.guildId,
            itemCount: itemLines.length,
            upgradeCount: upgradeLines.length,
        });

        const embed = createEmbed({
            title: `🎒 ${interaction.user.username}'s Inventory`,
            description,
        }).setThumbnail(interaction.user.displayAvatarURL());

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'inventory' })
};
