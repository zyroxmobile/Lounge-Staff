import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { getEconomyData } from '../../utils/economy.js';
import {
    getItemDefinition,
    getItemAutocompleteChoices,
} from '../../config/economy/itemCatalog.js';
import { setItemEquipped } from '../../services/economyInventoryService.js';
import { changeBalanceWithMetadata } from '../../services/economyTransactionService.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const PREPARED_SNACK_TTL = 30 * 60 * 1000;

export default {
    data: new SlashCommandBuilder()
        .setName('use')
        .setDescription('Equip tools or prepare a supported consumable')
        .addStringOption(option => option
            .setName('item_id')
            .setDescription('Choose an owned equipment item or supported consumable')
            .setRequired(true)
            .setAutocomplete(true))
        .addStringOption(option => option
            .setName('action')
            .setDescription('Choose how to use the item')
            .setRequired(true)
            .addChoices(
                { name: 'Equip', value: 'equip' },
                { name: 'Unequip', value: 'unequip' },
                { name: 'Repair', value: 'repair' },
                { name: 'Consume / Prepare', value: 'consume' },
            )),

    async autocomplete(interaction, client) {
        try {
            const focused = interaction.options.getFocused();
            const data = await getEconomyData(client, interaction.guildId, interaction.user.id);
            const ownedIds = Object.entries(data.inventory || {})
                .filter(([, quantity]) => Number(quantity) > 0)
                .map(([itemId]) => itemId);
            return interaction.respond(
                getItemAutocompleteChoices(focused, ownedIds).filter((choice) => {
                    const definition = getItemDefinition(choice.value);
                    return Boolean(definition?.equipmentSlot || (definition?.usable && choice.value === 'trail_snack'));
                })
            );
        } catch {
            return interaction.respond([]).catch(() => {});
        }
    },

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const itemId = interaction.options.getString('item_id')?.trim().toLowerCase();
        const action = interaction.options.getString('action');
        const definition = getItemDefinition(itemId);

        if (action === 'consume') {
            if (itemId !== 'trail_snack' || !definition?.usable) {
                throw createError('Item cannot be consumed here', ErrorTypes.USER_INPUT,
                    'Trail Snack is currently the supported consumable for `/use`. Other special passes are used automatically by their relevant activities.');
            }

            const preparedUntil = Date.now() + PREPARED_SNACK_TTL;
            const transaction = await changeBalanceWithMetadata(client, {
                guildId: interaction.guildId,
                userId: interaction.user.id,
                amount: null,
                balanceType: 'pouch',
                direction: 'none',
                transactionType: 'item_consumption',
                description: 'Prepared Trail Snack for the next successful wildlife observation',
                idempotencyKey: `use:${interaction.id}`,
                metadataUpdater: (current, balances, inventory) => {
                    const owned = Number(inventory.trail_snack) || 0;
                    if (owned < 1) {
                        throw createError('Trail Snack not owned', ErrorTypes.USER_INPUT,
                            'You do not have a Trail Snack in your inventory.');
                    }
                    if (current.preparedTrailSnack === true && Number(current.preparedTrailSnackUntil) > Date.now()) {
                        throw createError('Trail Snack already prepared', ErrorTypes.USER_INPUT,
                            'You already have a Trail Snack prepared for your next successful hunt.');
                    }
                    const inventoryNext = { ...(current.inventory || {}), trail_snack: owned - 1 };
                    return {
                        amount: 0,
                        direction: 'none',
                        balanceType: 'pouch',
                        metadata: {
                            ...current,
                            inventory: inventoryNext,
                            preparedTrailSnack: true,
                            preparedTrailSnackUntil: preparedUntil,
                        },
                        result: { itemId, preparedUntil },
                    };
                },
            });

            await InteractionHelper.safeEditReply(interaction, {
                embeds: [createEmbed({
                    title: transaction.duplicate ? 'Trail Snack Already Prepared' : '🍎 Trail Snack Prepared',
                    description: transaction.duplicate
                        ? 'This item-use interaction was already processed.'
                        : 'One Trail Snack has been consumed and prepared for your next successful `/hunt`. It will expire after 30 minutes if unused.',
                    color: 'success',
                })],
            });
            return;
        }

        if (action === 'repair') {
            if (!definition?.equipmentSlot || !Number.isSafeInteger(definition.durability)) {
                throw createError('Item cannot be repaired', ErrorTypes.USER_INPUT,
                    'Choose an owned tool with a durability value.');
            }
            const repairCost = 500;
            const transaction = await changeBalanceWithMetadata(client, {
                guildId: interaction.guildId,
                userId: interaction.user.id,
                amount: repairCost,
                balanceType: 'pouch',
                direction: 'remove',
                transactionType: 'equipment_repair',
                description: `Repaired ${definition.name} to full durability using one Polishing Cloth`,
                idempotencyKey: `use:${interaction.id}`,
                metadataUpdater: (current, balances, inventory, details) => {
                    const record = details?.[itemId];
                    if (!record || record.quantity < 1) {
                        throw createError('Equipment not owned', ErrorTypes.USER_INPUT,
                            `You do not own ${definition.name}.`);
                    }
                    const currentDurability = record.itemState?.durability;
                    if (currentDurability == null || currentDurability >= definition.durability) {
                        throw createError('Equipment does not need repair', ErrorTypes.USER_INPUT,
                            `${definition.name} is already at full durability.`);
                    }
                    const clothCount = Number(inventory.cleaning_cloth) || 0;
                    if (clothCount < 1) {
                        throw createError('Polishing Cloth required', ErrorTypes.USER_INPUT,
                            'You need one Polishing Cloth to repair equipment. Find one with `/tidy` or buy a Polishing Cloth Pack from `/shop`.');
                    }
                    const inventoryNext = { ...(current.inventory || {}), cleaning_cloth: clothCount - 1 };
                    return {
                        amount: repairCost,
                        direction: 'remove',
                        balanceType: 'pouch',
                        metadata: { ...current, inventory: inventoryNext },
                        inventoryStateChanges: [{
                            itemId,
                            patch: { durability: definition.durability },
                        }],
                        result: {
                            itemId,
                            itemName: definition.name,
                            oldDurability: currentDurability,
                            newDurability: definition.durability,
                            repairCost,
                        },
                    };
                },
            });
            await InteractionHelper.safeEditReply(interaction, {
                embeds: [createEmbed({
                    title: transaction.duplicate ? 'Repair Already Recorded' : '🧰 Equipment Repaired',
                    description: transaction.duplicate
                        ? 'This repair interaction was already processed.'
                        : `**${definition.name}** has been restored to **${definition.durability}/${definition.durability} durability**. One Polishing Cloth and ${repairCost.toLocaleString()} Crystals were used.`,
                    color: 'success',
                }).addFields({ name: 'Remaining Pouch', value: transaction.balances.pouchBalance.toLocaleString(), inline: true })],
            });
            return;
        }

        if (!definition?.equipmentSlot || !['equip', 'unequip'].includes(action)) {
            throw createError('Unsupported item action', ErrorTypes.USER_INPUT,
                'Choose an owned tool and select Equip, Unequip or Repair, or choose Trail Snack with Consume / Prepare.');
        }

        const result = await setItemEquipped(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            itemId,
            equipped: action === 'equip',
            idempotencyKey: `use:${interaction.id}`,
        });

        const state = result.itemState || {};
        const durability = state.durability === null || state.durability === undefined
            ? 'Unlimited'
            : `${state.durability}/${definition.durability}`;

        const embed = createEmbed({
            title: result.duplicate
                ? '🧰 Equipment Action Already Recorded'
                : action === 'equip' ? '🧰 Equipment Equipped' : '🧰 Equipment Unequipped',
            description:
                `${definition.emoji} **${definition.name}** is now ${state.equipped ? 'equipped' : 'unequipped'} in the **${definition.equipmentSlot}** slot.` +
                (state.durability === 0
                    ? '\n\n⚠️ This tool has no durability remaining and cannot be equipped.'
                    : ''),
            color: state.equipped ? 'success' : 'info',
        }).addFields(
            { name: 'Durability', value: durability, inline: true },
            { name: 'Effect', value: definition.description.slice(0, 1024), inline: true },
        );

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'use' }),
};
