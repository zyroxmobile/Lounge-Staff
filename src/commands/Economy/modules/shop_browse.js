import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType,
    MessageFlags,
    StringSelectMenuBuilder,
} from 'discord.js';
import { shopItems } from '../../../config/shop/items.js';
import { getEconomyData, formatCurrency } from '../../../utils/economy.js';
import { getItemDefinition } from '../../../config/economy/itemCatalog.js';
import { purchaseShopItem } from '../../../services/economyShopService.js';
import { createEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { handleInteractionError } from '../../../utils/errorHandler.js';

const PAGE_SIZE = 6;
const CATEGORIES = [
    { label: 'Equipment', value: 'equipment', description: 'Tools that improve activities' },
    { label: 'Exploration Supplies', value: 'exploration', description: 'Digging and wildlife supplies' },
    { label: 'Cleaning Equipment', value: 'cleaning', description: 'Brooms and cleaning tools' },
    { label: 'Consumables', value: 'consumables', description: 'One-use items and passes' },
    { label: 'Materials', value: 'materials', description: 'Resources for upgrades' },
    { label: 'Special Offers', value: 'special', description: 'Bank upgrades and server perks' },
];

function getCategoryItems(category) {
    return shopItems.filter((item) => item.shopCategory === category);
}

function purchaseDisabled(item, data) {
    if (item.type === 'role') return true; // Role grants use /buy's Discord role handler.
    const inventory = data.inventory || {};
    const upgrades = data.upgrades || {};
    if (item.type === 'upgrade' && upgrades[item.id]) return true;
    if (item.type === 'tool' && item.id !== 'bank_note' && Number(inventory[item.id]) > 0) return true;
    if (item.type === 'consumable' && item.maxQuantity && Number(inventory[item.id] || 0) >= item.maxQuantity) return true;
    if (item.type === 'tool' && item.maxQuantity && Number(inventory[item.id] || 0) >= item.maxQuantity) return true;
    if (item.type === 'material' && item.packQuantity && item.maxQuantity) {
        const definition = getItemDefinition(item.packItemId);
        const current = Number(inventory[item.packItemId]) || 0;
        if (current + item.packQuantity > item.maxQuantity) return true;
        if (!definition) return true;
    }
    return Number(data.pouchBalance) < Number(item.price);
}

async function getShopData(client, guildId, userId) {
    return getEconomyData(client, guildId, userId);
}

function buildEmbed({ category, page, pages, data, pageItems, status }) {
    const categoryLabel = CATEGORIES.find((entry) => entry.value === category)?.label || 'Shop';
    const embed = createEmbed({
        title: '◈ The Gaming Lounge Crystal Shop',
        description: `**Category:** ${categoryLabel}\n**Your pouch:** ${formatCurrency(data.pouchBalance)}\n\nBrowse up to six products per page. Purchase buttons buy one product; use /buy when you need a larger quantity or a configured server role.`,
        color: 'primary',
    });

    if (!pageItems.length) {
        embed.addFields({ name: 'No products in this category', value: 'Choose another category from the menu above.' });
    }

    for (const item of pageItems) {
        const definition = getItemDefinition(item.type === 'material' ? item.packItemId : item.id);
        const canAfford = Number(data.pouchBalance) >= Number(item.price);
        const ownedDisabled = purchaseDisabled(item, data) && canAfford;
        const availability = item.type === 'role'
            ? 'Use `/buy` for configured role assignment.'
            : !canAfford
                ? 'You cannot currently afford this product.'
                : ownedDisabled
                    ? 'Ownership or stack limit reached.'
                    : 'Available to purchase.';
        const description = item.type === 'material'
            ? `Adds ${item.packQuantity} × ${definition?.name || item.packItemId}.`
            : item.description;
        embed.addFields({
            name: `${item.emoji || definition?.emoji || '📦'} ${item.name} · ${definition?.rarity || 'standard'}`,
            value: `**Price:** ${formatCurrency(item.price)}\n${description}\n*${availability}*`,
            inline: true,
        });
    }

    if (status) embed.addFields({ name: 'Latest shop action', value: status.slice(0, 1024), inline: false });
    embed.setFooter({ text: `Page ${page + 1}/${pages} · Six products per page · Use /item to inspect owned items` });
    return embed;
}

function buildComponents({ sessionId, category, page, pages, pageItems, data, pendingItemId }) {
    const rows = [];
    const menu = new StringSelectMenuBuilder()
        .setCustomId(`shop:${sessionId}:category`)
        .setPlaceholder('Choose a shop category')
        .addOptions(CATEGORIES.map((entry) => ({
            label: entry.label,
            value: entry.value,
            description: entry.description,
            default: entry.value === category,
        })));
    rows.push(new ActionRowBuilder().addComponents(menu));

    for (let start = 0; start < pageItems.length; start += 3) {
        const group = pageItems.slice(start, start + 3).map((item) => {
            const disabled = purchaseDisabled(item, data);
            const canAfford = Number(data.pouchBalance) >= Number(item.price);
            const roleProduct = item.type === 'role';
            return new ButtonBuilder()
                .setCustomId(`shop:${sessionId}:buy:${item.id}`)
                .setLabel(roleProduct ? 'Role · /buy' : `Buy · ${item.price.toLocaleString()}`.slice(0, 80))
                .setStyle(ButtonStyle.Success)
                .setDisabled(Boolean(pendingItemId) || disabled || roleProduct || !canAfford);
        });
        if (group.length) rows.push(new ActionRowBuilder().addComponents(group));
    }

    const navigation = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`shop:${sessionId}:prev`)
            .setLabel('Previous')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page <= 0),
        new ButtonBuilder()
            .setCustomId(`shop:${sessionId}:next`)
            .setLabel('Next')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page >= pages - 1),
    );
    rows.push(navigation);

    if (pendingItemId) {
        const pending = shopItems.find((entry) => entry.id === pendingItemId);
        rows.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`shop:${sessionId}:confirm`)
                .setLabel(`Confirm ${pending?.name || 'Purchase'}`.slice(0, 80))
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
                .setCustomId(`shop:${sessionId}:cancel`)
                .setLabel('Cancel')
                .setStyle(ButtonStyle.Secondary),
        ));
    }
    return rows;
}

export default {
    async execute(interaction, config, client) {
        try {
            let category = 'equipment';
            let page = 0;
            let status = '';
            let pendingItemId = null;
            let purchaseInProgress = false;
            let data = await getShopData(client, interaction.guildId, interaction.user.id);
            const sessionId = interaction.id;

            const render = async () => {
                data = await getShopData(client, interaction.guildId, interaction.user.id);
                const all = getCategoryItems(category);
                const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
                page = Math.min(Math.max(0, page), pages - 1);
                const pageItems = all.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
                return {
                    embeds: [buildEmbed({ category, page, pages, data, pageItems, status })],
                    components: buildComponents({ sessionId, category, page, pages, pageItems, data, pendingItemId }),
                };
            };

            const message = await interaction.reply({
                ...(await render()),
                flags: MessageFlags.Ephemeral,
                fetchReply: true,
            });

            const collector = message.createMessageComponentCollector({ time: 300_000 });
            collector.on('collect', async (component) => {
                if (component.user.id !== interaction.user.id) {
                    await component.reply({ content: 'This shop session belongs to the member who opened it.', flags: MessageFlags.Ephemeral }).catch(() => {});
                    return;
                }

                if (purchaseInProgress) {
                    await component.reply({ content: 'A purchase is already being processed. Please wait for its result.', flags: MessageFlags.Ephemeral }).catch(() => {});
                    return;
                }

                try {
                    if (component.isStringSelectMenu()) {
                        await component.deferUpdate();
                        category = component.values[0];
                        page = 0;
                        pendingItemId = null;
                        status = '';
                        await message.edit(await render());
                        return;
                    }

                    const parts = component.customId.split(':');
                    const action = parts[2];
                    if (action === 'prev' || action === 'next') {
                        await component.deferUpdate();
                        page += action === 'next' ? 1 : -1;
                        pendingItemId = null;
                        status = '';
                        await message.edit(await render());
                        return;
                    }

                    if (action === 'buy') {
                        await component.deferUpdate();
                        const itemId = parts.slice(3).join(':');
                        const item = shopItems.find((entry) => entry.id === itemId);
                        if (!item || item.type === 'role') {
                            status = 'Use `/buy` for this configured server role product.';
                            pendingItemId = null;
                        } else if (purchaseDisabled(item, data)) {
                            status = 'This product is no longer available to your account or you cannot afford it.';
                            pendingItemId = null;
                        } else {
                            pendingItemId = itemId;
                            status = `Confirm purchase of **${item.name}** for **${formatCurrency(item.price)}**. No Crystals have been deducted yet.`;
                        }
                        await message.edit(await render());
                        return;
                    }

                    if (action === 'cancel') {
                        await component.deferUpdate();
                        pendingItemId = null;
                        status = 'Purchase cancelled. No Crystals or inventory items were changed.';
                        await message.edit(await render());
                        return;
                    }

                    if (action === 'confirm') {
                        if (purchaseInProgress) {
                            await component.reply({ content: 'This purchase is already being processed.', flags: MessageFlags.Ephemeral }).catch(() => {});
                            return;
                        }
                        purchaseInProgress = true;
                        await component.deferUpdate();
                        const itemId = pendingItemId;
                        const item = shopItems.find((entry) => entry.id === itemId);
                        if (!item || item.type === 'role') {
                            status = 'That product is no longer available in this shop session.';
                            pendingItemId = null;
                            purchaseInProgress = false;
                            await message.edit(await render());
                            return;
                        }
                        try {
                            const purchase = await purchaseShopItem(client, {
                                guildId: interaction.guildId,
                                userId: interaction.user.id,
                                itemId,
                                quantity: 1,
                                idempotencyKey: `shop:${component.id}`,
                            });
                            status = purchase.duplicate
                                ? `${item.name}: this purchase confirmation was already processed.`
                                : `Purchased ${item.name} for ${formatCurrency(purchase.totalCost)}. New pouch: ${formatCurrency(purchase.balances.pouchBalance)}.`;
                        } catch (error) {
                            status = error.userMessage || 'The purchase could not be completed. Your balance and inventory were not changed.';
                        }
                        pendingItemId = null;
                        purchaseInProgress = false;
                        await message.edit(await render());
                    }
                } catch (error) {
                    purchaseInProgress = false;
                    logger.error('Shop component interaction failed', { error: error.message, sessionId });
                    if (!component.deferred && !component.replied) {
                        await component.reply({ content: 'That shop action could not be completed. Please reopen `/shop`.', flags: MessageFlags.Ephemeral }).catch(() => {});
                    }
                }
            });

            collector.on('end', async () => {
                try {
                    const current = await message.fetch();
                    await current.edit({ components: [] });
                } catch (error) {
                    logger.debug('Shop session expired; components could not be removed', { error: error.message });
                }
            });
        } catch (error) {
            await handleInteractionError(interaction, error, { command: 'shop_browse' });
        }
    },
};
