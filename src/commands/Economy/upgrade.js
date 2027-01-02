import { assertEconomyFeatureUnlocked } from '../../services/economyProgressionService.js';
import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { getEconomyData } from '../../utils/economy.js';
import { getItemDefinition, getItemAutocompleteChoices } from '../../config/economy/itemCatalog.js';
import { getEquipmentUpgradeQuote, upgradeEquipment } from '../../services/economyEquipmentService.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('upgrade')
        .setDescription('Upgrade eligible equipment using Crystals and materials')
        .addStringOption(option => option
            .setName('item_id')
            .setDescription('Choose equipment you own with an available upgrade')
            .setRequired(true)
            .setAutocomplete(true))
        .addBooleanOption(option => option
            .setName('confirm')
            .setDescription('Set true to complete the quoted upgrade')
            .setRequired(true)),

    async autocomplete(interaction, client) {
        try {
            const query = interaction.options.getFocused();
            const data = await getEconomyData(client, interaction.guildId, interaction.user.id);
            const owned = Object.entries(data.inventory || {})
                .filter(([, quantity]) => Number(quantity) > 0)
                .map(([itemId]) => itemId);
            return interaction.respond(getItemAutocompleteChoices(query, owned).filter((choice) => {
                const item = getItemDefinition(choice.value);
                return Boolean(item?.equipmentSlot && item.upgradePlan?.length);
            }));
        } catch {
            return interaction.respond([]).catch(() => {});
        }
    },

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;
        await assertEconomyFeatureUnlocked(client, interaction.guildId, interaction.user.id, 'equipment_upgrade');
        const itemId = interaction.options.getString('item_id')?.trim().toLowerCase();
        const confirm = interaction.options.getBoolean('confirm');
        const item = getItemDefinition(itemId);
        if (!item?.equipmentSlot || !item.upgradePlan?.length) {
            throw createError('Item cannot be upgraded', ErrorTypes.USER_INPUT,
                'Choose an owned equipment item with an upgrade path.');
        }

        if (!confirm) {
            const quote = await getEquipmentUpgradeQuote(client, interaction.guildId, interaction.user.id, itemId);
            const materialLines = quote.materials.length
                ? quote.materials.map((material) => `${material.name}: **${material.owned}/${material.required}**`).join('\n')
                : 'No additional materials required.';
            const embed = createEmbed({
                title: `🛠️ Upgrade Quote — ${item.name}`,
                description: `Upgrade level **${quote.currentLevel} → ${quote.nextLevel}**\nNew tier bonus: **+${Math.round(quote.bonus * 100)}%**\n\n**Cost:** ${quote.cost.toLocaleString()} Crystals\n**Materials:**\n${materialLines}\n\n${quote.affordable ? 'You have the required resources.' : 'You do not currently have all required resources.'}\nNo Crystals or materials have been consumed yet.`,
                color: quote.affordable ? 'info' : 'warning',
            }).addFields({ name: 'Pouch Balance', value: quote.pouchBalance.toLocaleString(), inline: true })
                .setFooter({ text: 'Run /upgrade again with the same item and confirm:true to apply the upgrade.' });
            await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
            return;
        }

        const result = await upgradeEquipment(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            itemId,
            idempotencyKey: `upgrade:${interaction.id}`,
        });
        const materialText = (result.materials || []).length
            ? result.materials.map((material) => `${getItemDefinition(material.itemId)?.name || material.itemId} ×${material.quantity}`).join(', ')
            : 'No extra materials';
        const embed = createEmbed({
            title: result.duplicate ? 'Upgrade Already Recorded' : '🛠️ Equipment Upgrade Complete',
            description: result.duplicate
                ? 'This upgrade interaction was already processed. No second charge was made.'
                : `**${item.name}** advanced from upgrade level **${result.oldLevel}** to **${result.newLevel}**. The new tier bonus is **+${Math.round(result.bonus * 100)}%**.`,
            color: 'success',
        }).addFields(
            { name: 'Crystal Cost', value: result.cost.toLocaleString(), inline: true },
            { name: 'Materials Used', value: materialText, inline: true },
            { name: 'New Pouch Balance', value: result.pouchBalance.toLocaleString(), inline: true },
        );
        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'upgrade' }),
};
