import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import { getItemDefinition, getRarityColor, getCumulativeUpgradeBonus } from '../../config/economy/itemCatalog.js';
import { applyEconomyOutcome } from '../../services/economyItemService.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const COOLDOWN_MS = 15_000;
const DISCOVERIES = [
    { itemId: 'stone_fragment', weight: 27 },
    { itemId: 'mossy_seed', weight: 24 },
    { itemId: 'feather_bundle', weight: 17 },
    { itemId: 'raw_quartz', weight: 14 },
    { itemId: 'old_coin', weight: 9 },
    { itemId: 'fossil_fragment', weight: 6 },
    { itemId: 'ancient_token', weight: 3 },
];

function chooseDiscovery(rareBonus = 0) {
    const adjusted = DISCOVERIES.map((entry, index) => ({
        ...entry,
        weight: entry.weight * (index >= 4 ? 1 + rareBonus : 1),
    }));
    const total = adjusted.reduce((sum, entry) => sum + entry.weight, 0);
    let roll = Math.random() * total;
    for (const entry of adjusted) {
        roll -= entry.weight;
        if (roll <= 0) return entry.itemId;
    }
    return adjusted[0].itemId;
}

function isUsableTool(record) {
    return Boolean(record?.itemState?.equipped &&
        (record.itemState.durability == null || Number(record.itemState.durability) > 0));
}

export default {
    data: new SlashCommandBuilder()
        .setName('dig')
        .setDescription('Dig for seeds, minerals, critters, fossils and buried finds'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;
        const now = Date.now();

        const outcome = await applyEconomyOutcome(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            idempotencyKey: `dig:${interaction.id}`,
            transactionType: 'dig_reward',
            description: 'Tool-oriented excavation activity',
            currencyAmount: 0,
            metadataUpdater: (current, balances, inventory, details) => {
                const cooldowns = { ...(current.cooldowns || {}) };
                const remaining = (Number(cooldowns.dig) || 0) + COOLDOWN_MS - now;
                if (remaining > 0) {
                    throw createError('Dig cooldown active', ErrorTypes.RATE_LIMIT,
                        `Your next dig is available in **${Math.ceil(remaining / 1000)} seconds**.`,
                        { remaining, cooldownType: 'dig' });
                }

                const shovel = details?.shovel;
                const shovelActive = isUsableTool(shovel);
                const upgradeBonus = shovelActive
                    ? getCumulativeUpgradeBonus('shovel', shovel.itemState?.upgradeLevel)
                    : 0;
                const rareBonus = shovelActive ? Math.min(0.2, 0.08 + upgradeBonus) : 0;
                const failureChance = shovelActive ? 0.07 : 0.12;
                const foundNothing = Math.random() < failureChance;
                const itemId = foundNothing ? null : chooseDiscovery(rareBonus);
                const item = itemId ? getItemDefinition(itemId) : null;
                const crystalReward = !foundNothing && Math.random() < (shovelActive ? 0.14 : 0.1)
                    ? Math.floor(Math.random() * 7001) + 2000
                    : 0;

                const inventoryNext = { ...(current.inventory || {}) };
                if (itemId) inventoryNext[itemId] = (Number(inventoryNext[itemId]) || 0) + 1;
                const inventoryStateChanges = [];
                if (shovelActive && shovel.itemState.durability != null) {
                    const nextDurability = Math.max(0, Number(shovel.itemState.durability) - 1);
                    inventoryStateChanges.push({ itemId: 'shovel', patch: {
                        durability: nextDurability,
                        ...(nextDurability === 0 ? { equipped: false } : {}),
                    } });
                }

                const receipt = {
                    itemId,
                    itemName: item?.name || null,
                    itemEmoji: item?.emoji || null,
                    rarity: item?.rarity || null,
                    foundNothing,
                    crystalReward,
                    shovelUsed: shovelActive,
                    rareBonus,
                    completedAt: now,
                };
                return {
                    currencyAmount: crystalReward,
                    metadata: {
                        ...current,
                        inventory: inventoryNext,
                        cooldowns: { ...cooldowns, dig: now },
                        lastDigReceipt: receipt,
                    },
                    inventoryStateChanges,
                    description: `Dig result; shovel=${shovelActive}; discovery=${itemId || 'none'}; crystals=${crystalReward}`,
                    result: receipt,
                };
            },
        });

        const result = outcome.result || {};
        const description = result.foundNothing
            ? 'You excavated carefully, but this patch contained no useful discovery.'
            : `You uncovered **${result.itemEmoji || '📦'} ${result.itemName || 'a discovery'}**. It was added to your inventory.`;
        const crystalLine = result.crystalReward
            ? `\n\nYou also recovered **${formatCurrency(result.crystalReward)}**.` : '';
        const toolLine = result.shovelUsed
            ? '\n🪏 Your equipped Field Shovel improved the discovery table and lost 1 durability.'
            : '\nYou used the basic digging method; an equipped Field Shovel can improve discoveries.';
        const embed = createEmbed({
            title: outcome.duplicate ? '🪏 Dig Already Recorded' : result.foundNothing ? '🪏 Nothing Found' : '🪏 Discovery Found!',
            description: `${description}${crystalLine}${toolLine}`,
            color: result.rarity ? getRarityColor(result.rarity) : result.foundNothing ? 'warning' : 'success',
        }).addFields({ name: 'Pouch Balance', value: formatCurrency(outcome.balances.pouchBalance), inline: true });
        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'dig' }),
};
