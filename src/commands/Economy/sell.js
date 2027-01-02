import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { formatCurrency, getEconomyData } from '../../utils/economy.js';
import { getSellableItemAutocompleteChoices } from '../../config/economy/itemCatalog.js';
import { getSaleQuote, sellInventoryItem } from '../../services/economySellService.js';
import { withErrorHandling } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('sell')
        .setDescription('Sell eligible items from your inventory for Crystals')
        .addStringOption(option => option
            .setName('item_id')
            .setDescription('Choose an item you own that can be sold')
            .setRequired(true)
            .setAutocomplete(true))
        .addIntegerOption(option => option
            .setName('quantity')
            .setDescription('How many to sell')
            .setRequired(false)
            .setMinValue(1)
            .setMaxValue(999))
        .addBooleanOption(option => option
            .setName('confirm')
            .setDescription('Set true to complete the sale after reviewing the quote')
            .setRequired(true)),

    async autocomplete(interaction, client) {
        try {
            const query = interaction.options.getFocused();
            const data = await getEconomyData(client, interaction.guildId, interaction.user.id);
            return interaction.respond(getSellableItemAutocompleteChoices(query, data.inventory || {}));
        } catch {
            return interaction.respond([]).catch(() => {});
        }
    },

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;
        const itemId = interaction.options.getString('item_id');
        const quantity = interaction.options.getInteger('quantity') || 1;
        const confirm = interaction.options.getBoolean('confirm');

        if (!confirm) {
            const quote = await getSaleQuote(client, interaction.guildId, interaction.user.id, itemId, quantity);
            const embed = createEmbed({
                title: '◈ Sale Quote — Confirmation Required',
                description: `You are about to sell **${quote.quantity} × ${quote.item.emoji} ${quote.item.name}**. No items or Crystals have changed yet.`,
                color: 'info',
            }).addFields(
                { name: 'Base Value per Item', value: formatCurrency(quote.baseUnitValue), inline: true },
                { name: 'Sale Bonus', value: `${(quote.bonusRate * 100).toFixed(1)}%`, inline: true },
                { name: 'Total Payout', value: formatCurrency(quote.payout), inline: true },
            ).setFooter({ text: 'Run /sell again with the same item and quantity and confirm:true to complete the sale.' });
            await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
            return;
        }

        const result = await sellInventoryItem(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            itemId,
            quantity,
            idempotencyKey: `sell:${interaction.id}`,
        });
        const itemLabel = result.item?.name || itemId;
        const bonusRate = Number(result.bonusRate) || 0;
        const embed = createEmbed({
            title: result.duplicate ? 'Sale Already Processed' : '◈ Sale Completed',
            description: result.duplicate
                ? `This sale interaction was already processed. The original payout was **${formatCurrency(result.payout)}**. No second payout was issued.`
                : `Sold **${result.quantity} × ${result.item.emoji} ${itemLabel}** for **${formatCurrency(result.payout)}**. The item quantity was removed and the Crystal payout was credited together.`,
            color: 'success',
        }).addFields(
            { name: 'Applied Sale Bonus', value: `${(bonusRate * 100).toFixed(1)}%`, inline: true },
            { name: 'Payout', value: formatCurrency(result.payout), inline: true },
            { name: 'New Pouch Balance', value: formatCurrency(result.pouchBalance), inline: true },
        );
        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'sell' }),
};
