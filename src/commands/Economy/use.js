import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { getEconomyData } from '../../utils/economy.js';
import {
    getItemDefinition,
    getItemAutocompleteChoices,
} from '../../config/economy/itemCatalog.js';
import { setItemEquipped } from '../../services/economyInventoryService.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('use')
        .setDescription('Equip or unequip an owned activity tool')
        .addStringOption(option =>
            option
                .setName('item_id')
                .setDescription('Choose an owned equipment item')
                .setRequired(true)
                .setAutocomplete(true)
        )
        .addStringOption(option =>
            option
                .setName('action')
                .setDescription('Choose whether to equip or unequip the item')
                .setRequired(true)
                .addChoices(
                    { name: 'Equip', value: 'equip' },
                    { name: 'Unequip', value: 'unequip' },
                )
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
            const choices = getItemAutocompleteChoices(focused, ownedIds)
                .filter((choice) => Boolean(getItemDefinition(choice.value)?.equipmentSlot));
            return interaction.respond(choices);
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

        if (!definition || !definition.equipmentSlot) {
            throw createError(
                'Item cannot be equipped',
                ErrorTypes.USER_INPUT,
                'Choose an owned tool with an equipment slot. Use `/item` to inspect your items.'
            );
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
            {
                name: 'Durability',
                value: durability,
                inline: true,
            },
            {
                name: 'Effect',
                value: definition.description.slice(0, 1024),
                inline: true,
            }
        );

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'use' }),
};
