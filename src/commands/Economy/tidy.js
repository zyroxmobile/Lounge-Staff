import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import { getItemDefinition, getRarityColor, getCumulativeUpgradeBonus } from '../../config/economy/itemCatalog.js';
import { applyEconomyOutcome } from '../../services/economyItemService.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const COOLDOWN_MS = 15_000;
const FINDS = [
    { id: 'cleaning_cloth', weight: 28 },
    { id: 'forgotten_receipt', weight: 24 },
    { id: 'mossy_seed', weight: 20 },
    { id: 'stone_fragment', weight: 14 },
    { id: 'old_coin', weight: 9 },
    { id: 'polished_shard', weight: 4 },
    { id: 'lost_badge', weight: 1 },
];

function weightedFind(multiplier) {
    const adjusted = FINDS.map((entry, index) => ({
        ...entry,
        weight: entry.weight * (index >= 5 ? multiplier : 1),
    }));
    const total = adjusted.reduce((sum, entry) => sum + entry.weight, 0);
    let roll = Math.random() * total;
    for (const entry of adjusted) {
        roll -= entry.weight;
        if (roll <= 0) return entry.id;
    }
    return adjusted[0].id;
}

function usableTool(record) {
    return Boolean(record?.itemState?.equipped &&
        (record.itemState.durability == null || Number(record.itemState.durability) > 0));
}

function decrementTool(toolId, record) {
    if (!record || record.itemState?.durability == null) return null;
    const durability = Math.max(0, Number(record.itemState.durability) - 1);
    return {
        itemId: toolId,
        patch: { durability, ...(durability === 0 ? { equipped: false } : {}) },
    };
}

export default {
    data: new SlashCommandBuilder()
        .setName('tidy')
        .setDescription('Clean a lounge area and discover useful items and materials')
        .addStringOption(option => option
            .setName('tool')
            .setDescription('Choose hands or one of your equipped cleaning tools')
            .setRequired(false)
            .addChoices(
                { name: 'Auto (best equipped tool)', value: 'auto' },
                { name: 'Hands (no equipment)', value: 'hands' },
                { name: 'Lounge Broom', value: 'broom' },
                { name: 'Turbo Vacuum', value: 'vacuum' },
            )),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const now = Date.now();
        const requestedTool = interaction.options.getString('tool') || 'auto';
        const outcome = await applyEconomyOutcome(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            idempotencyKey: `tidy:${interaction.id}`,
            transactionType: 'tidy_reward',
            description: 'Lounge cleaning activity',
            currencyAmount: 0,
            metadataUpdater: (current, balances, inventory, details) => {
                const cooldowns = { ...(current.cooldowns || {}) };
                const remaining = (Number(cooldowns.tidy) || 0) + COOLDOWN_MS - now;
                if (remaining > 0) {
                    throw createError('Tidy cooldown active', ErrorTypes.RATE_LIMIT,
                        `You have just finished cleaning. Try again in **${Math.ceil(remaining / 1000)} seconds**.`,
                        { remaining, cooldownType: 'tidy' });
                }

                let toolId = null;
                if (requestedTool === 'vacuum' || requestedTool === 'broom') {
                    const selected = details?.[requestedTool];
                    if (!usableTool(selected)) {
                        throw createError('Cleaning tool unavailable', ErrorTypes.USER_INPUT,
                            `You need to own and equip the ${requestedTool === 'vacuum' ? 'Turbo Vacuum' : 'Lounge Broom'} before choosing it. Use \`/use\` to equip it.`);
                    }
                    toolId = requestedTool;
                } else if (requestedTool === 'auto') {
                    toolId = usableTool(details?.vacuum) ? 'vacuum' : usableTool(details?.broom) ? 'broom' : null;
                }

                const tool = toolId ? details[toolId] : null;
                const baseMultiplier = toolId === 'vacuum' ? 1.3 : toolId === 'broom' ? 1.15 : 1;
                const upgradeBonus = toolId ? getCumulativeUpgradeBonus(toolId, tool.itemState?.upgradeLevel) : 0;
                const multiplier = Math.min(1.5, baseMultiplier + upgradeBonus);
                const itemId = weightedFind(multiplier);
                const item = getItemDefinition(itemId);
                const bonusItem = Math.random() < (toolId === 'vacuum' ? 0.22 : toolId === 'broom' ? 0.14 : 0.08)
                    ? 'cleaning_cloth' : null;
                const rawCrystalReward = Math.random() < 0.45
                    ? Math.floor(Math.random() * 7001) + 3000 : 0;
                const crystalReward = rawCrystalReward > 0
                    ? Math.min(10000, Math.round(rawCrystalReward * multiplier)) : 0;

                const inventoryNext = { ...(current.inventory || {}) };
                inventoryNext[itemId] = (Number(inventoryNext[itemId]) || 0) + 1;
                if (bonusItem) inventoryNext[bonusItem] = (Number(inventoryNext[bonusItem]) || 0) + 1;

                const inventoryStateChanges = [];
                const durabilityChange = decrementTool(toolId, tool);
                if (durabilityChange) inventoryStateChanges.push(durabilityChange);

                const receipt = {
                    itemId,
                    itemName: item?.name || itemId,
                    itemEmoji: item?.emoji || '📦',
                    rarity: item?.rarity || 'common',
                    bonusItem,
                    toolUsed: toolId,
                    multiplier,
                    crystalReward,
                    completedAt: now,
                };
                return {
                    currencyAmount: crystalReward,
                    metadata: {
                        ...current,
                        inventory: inventoryNext,
                        cooldowns: { ...cooldowns, tidy: now },
                        lastTidyReceipt: receipt,
                    },
                    inventoryStateChanges,
                    description: `Tidy activity; tool=${toolId || 'hands'}; item=${itemId}; crystals=${crystalReward}`,
                    result: receipt,
                };
            },
        });

        const result = outcome.result || {};
        const toolName = result.toolUsed === 'vacuum' ? 'Turbo Vacuum'
            : result.toolUsed === 'broom' ? 'Lounge Broom' : 'your hands';
        const bonusLine = result.bonusItem
            ? `\n🧽 Bonus find: **${getItemDefinition(result.bonusItem)?.name || result.bonusItem}**.` : '';
        const crystalLine = result.crystalReward
            ? `\n\nYou also earned **${formatCurrency(result.crystalReward)}**.`
            : '\n\nNo Crystal bonus this time, but your discovery is safely stored.';
        const embed = createEmbed({
            title: outcome.duplicate ? '🧹 Tidy Already Recorded' : '🧹 Area Cleaned!',
            description: `You cleaned the lounge using **${toolName}** and found **${result.itemEmoji || '📦'} ${result.itemName || 'a useful item'}**. It was added to your inventory.${bonusLine}${crystalLine}`,
            color: getRarityColor(result.rarity || 'common'),
        }).addFields(
            { name: 'Pouch Balance', value: formatCurrency(outcome.balances.pouchBalance), inline: true },
            { name: 'Tool Bonus', value: `${Math.round(((result.multiplier || 1) - 1) * 100)}%`, inline: true },
        );
        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'tidy' }),
};
