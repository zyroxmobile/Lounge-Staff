import { SlashCommandBuilder } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { shopItems, validatePurchase } from '../../config/shop/items.js';
import { getItemDefinition } from '../../config/economy/itemCatalog.js';
import { formatCurrency } from '../../utils/economy.js';
import { getGuildConfig } from '../../services/config/guildConfig.js';
import {
    changeBalance,
    changeBalanceWithMetadata,
} from '../../services/economyTransactionService.js';

import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';

import { InteractionHelper } from '../../utils/interactionHelper.js';

function validateQuantity(item, quantity, metadata) {
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) {
        throw createError(
            'Invalid purchase quantity',
            ErrorTypes.VALIDATION,
            'Choose a quantity from 1 to 10.'
        );
    }

    const definition = getItemDefinition(item.id);
    const maximum = definition?.maxQuantity ?? item.maxQuantity ?? null;
    const current = Number(metadata.inventory?.[item.id]) || 0;

    if (maximum !== null && current + quantity > maximum) {
        throw createError(
            'Inventory limit reached',
            ErrorTypes.VALIDATION,
            `You can hold at most ${maximum} **${item.name}**.`
        );
    }

    const isUnique =
        item.type === 'role' ||
        item.type === 'upgrade' ||
        (item.type === 'tool' && item.id !== 'bank_note') ||
        (definition && definition.stackable === false);

    if (isUnique && quantity !== 1) {
        throw createError(
            'Invalid item quantity',
            ErrorTypes.VALIDATION,
            `You can only purchase one **${item.name}** at a time.`
        );
    }

    if (isUnique && current > 0) {
        throw createError(
            'Item already owned',
            ErrorTypes.VALIDATION,
            `You already own **${item.name}**.`
        );
    }
}

export default {
    data: new SlashCommandBuilder()
        .setName('buy')
        .setDescription('Buy an item or perk from the Crystal shop')
        .addStringOption(option =>
            option
                .setName('item_id')
                .setDescription('ID of the item to buy')
                .setRequired(true)
        )
        .addIntegerOption(option =>
            option
                .setName('quantity')
                .setDescription('Quantity to buy (default: 1)')
                .setRequired(false)
                .setMinValue(1)
                .setMaxValue(10)
        ),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const guildId = interaction.guildId;
        const userId = interaction.user.id;
        const itemId = interaction.options.getString('item_id').trim().toLowerCase();
        const quantity = interaction.options.getInteger('quantity') || 1;

        const item = shopItems.find(entry => entry.id === itemId);

        if (!item) {
            throw createError(
                'Shop item not found',
                ErrorTypes.VALIDATION,
                `The item ID \`${itemId}\` does not exist in the shop.`,
                { itemId }
            );
        }

        validateQuantity(item, quantity, { inventory: {} });

        const totalCost = item.price * quantity;

        if (!Number.isSafeInteger(totalCost) || totalCost <= 0) {
            throw createError(
                'Invalid purchase total',
                ErrorTypes.VALIDATION,
                'The purchase total is invalid.'
            );
        }

        let premiumRoleId = null;
        let premiumRole = null;

        if (item.type === 'role' && itemId === 'premium_role') {
            const guildConfig = await getGuildConfig(client, guildId);
            premiumRoleId = guildConfig?.premiumRoleId || null;

            if (!premiumRoleId) {
                throw createError(
                    'Premium role not configured',
                    ErrorTypes.CONFIGURATION,
                    'The **Premium Shop Role** has not been configured by a server administrator yet.'
                );
            }

            premiumRole = interaction.guild.roles.cache.get(premiumRoleId);

            if (!premiumRole) {
                throw createError(
                    'Premium role not found',
                    ErrorTypes.CONFIGURATION,
                    'The configured premium role no longer exists in this guild.'
                );
            }

            if (interaction.member?.roles?.cache?.has(premiumRoleId)) {
                throw createError(
                    'Role already owned',
                    ErrorTypes.VALIDATION,
                    `You already have the **${item.name}** role.`
                );
            }
        }

        let transaction;

        if (item.type === 'role') {
            transaction = await changeBalance(client, {
                guildId,
                userId,
                amount: totalCost,
                balanceType: 'pouch',
                direction: 'remove',
                transactionType: 'shop_purchase',
                description: `Shop purchase: ${item.id} x${quantity}`,
                idempotencyKey: `buy:${interaction.id}`,
            });
        } else {
            transaction = await changeBalanceWithMetadata(client, {
                guildId,
                userId,
                amount: totalCost,
                balanceType: 'pouch',
                direction: 'remove',
                transactionType: 'shop_purchase',
                description: `Shop purchase: ${item.id} x${quantity}`,
                idempotencyKey: `buy:${interaction.id}`,

                metadataUpdater: (current) => {
                    const check = validatePurchase(itemId, current);

                    if (!check.valid) {
                        throw createError(
                            'Purchase validation failed',
                            ErrorTypes.VALIDATION,
                            check.reason,
                            { itemId, quantity }
                        );
                    }

                    validateQuantity(item, quantity, current);

                    const metadata = {
                        ...current,
                        inventory: { ...(current.inventory || {}) },
                        upgrades: { ...(current.upgrades || {}) },
                    };

                    if (item.type === 'upgrade') {
                        metadata.upgrades[itemId] = true;
                    } else if (
                        item.type === 'consumable' ||
                        item.type === 'tool'
                    ) {
                        metadata.inventory[itemId] =
                            (Number(metadata.inventory[itemId]) || 0) + quantity;
                    }

                    const receipt = {
                        itemId,
                        quantity,
                        totalCost,
                        purchasedAt: Date.now(),
                    };

                    metadata.lastPurchaseReceipt = receipt;

                    return {
                        amount: totalCost,
                        direction: 'remove',
                        balanceType: 'pouch',
                        metadata,
                        result: receipt,
                    };
                },
            });
        }

        let roleNote = '';

        if (item.type === 'role' && !transaction.duplicate) {
            try {
                await interaction.member.roles.add(
                    premiumRole,
                    `Purchased shop role: ${item.name}`
                );

                roleNote = `\n\n👑 **The role ${premiumRole.toString()} has been granted to you!**`;
            } catch (roleError) {
                try {
                    await changeBalance(client, {
                        guildId,
                        userId,
                        amount: totalCost,
                        balanceType: 'pouch',
                        direction: 'add',
                        transactionType: 'purchase_refund',
                        description: `Refund for failed role grant: ${item.id}`,
                        idempotencyKey: `buy-refund:${interaction.id}`,
                    });
                } catch (refundError) {
                    throw createError(
                        'Role grant and refund both failed',
                        ErrorTypes.DATABASE,
                        'Discord could not grant the role, and the automatic refund also failed. Please contact a server administrator with this interaction ID.',
                        {
                            interactionId: interaction.id,
                            roleError: roleError.message,
                            refundError: refundError.message,
                        }
                    );
                }

                throw createError(
                    'Role assignment failed',
                    ErrorTypes.DISCORD_API,
                    'Discord could not grant the role. Your Crystals have been refunded.',
                    {
                        roleId: premiumRoleId,
                        interactionId: interaction.id,
                    }
                );
            }
        }

        const pouchBalance = transaction.balances?.pouchBalance;

        const successDescription =
            `You purchased ${quantity}x **${item.name}** for **${formatCurrency(totalCost)}**!` +
            (item.type === 'upgrade'
                ? '\n\n✨ **Your upgrade is now active!**'
                : '') +
            (item.type === 'consumable' || item.type === 'tool'
                ? `\n\n🎒 **Added ${quantity}x ${item.name} to your inventory!**`
                : '') +
            (getItemDefinition(itemId)?.equipmentSlot
                ? '\n\n🧰 This tool starts unequipped. Use `/use` to equip it before its activity bonus applies.'
                : '') +
            roleNote;

        const embed = successEmbed(
            transaction.duplicate
                ? '💎 Purchase Already Processed'
                : '💎 Purchase Successful',
            `${transaction.duplicate ? 'This interaction was already processed. ' : ''}${successDescription}`
        ).addFields({
            name: 'New Pouch Balance',
            value: formatCurrency(pouchBalance),
            inline: true,
        });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
        });
    }, { command: 'buy' }),
};
