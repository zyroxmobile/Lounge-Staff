import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import {
    getItemDefinition,
    getRarityColor,
    getCumulativeUpgradeBonus,
} from '../../config/economy/itemCatalog.js';
import { applyEconomyOutcome } from '../../services/economyItemService.js';
import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const FISH_COOLDOWN = 15 * 1000;

const FISH_IDS = [
    { id: 'fish_bass', weight: 30 },
    { id: 'fish_salmon', weight: 25 },
    { id: 'fish_trout', weight: 20 },
    { id: 'fish_tuna', weight: 10 },
    { id: 'fish_swordfish', weight: 7 },
    { id: 'fish_octopus', weight: 4 },
    { id: 'fish_lobster', weight: 2 },
    { id: 'fish_shark', weight: 1.5 },
    { id: 'fish_whale', weight: 0.5 },
];

function chooseFish() {
    const total = FISH_IDS.reduce((sum, fish) => sum + fish.weight, 0);
    let roll = Math.random() * total;
    for (const fish of FISH_IDS) {
        roll -= fish.weight;
        if (roll <= 0) return fish.id;
    }
    return FISH_IDS[0].id;
}

function isUsableRod(record) {
    return Boolean(
        record &&
        record.itemState?.equipped === true &&
        (record.itemState.durability === null ||
            record.itemState.durability === undefined ||
            Number(record.itemState.durability) > 0)
    );
}

export default {
    data: new SlashCommandBuilder()
        .setName('fish')
        .setDescription('Go fishing and add your catch to your inventory'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const now = Date.now();

        const outcome = await applyEconomyOutcome(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            idempotencyKey: `fish:${interaction.id}`,
            transactionType: 'fish_catch',
            description: 'Fishing attempt and catch outcome',
            currencyAmount: 0,

            metadataUpdater: (current, balances, currentInventory, inventoryDetails) => {
                const cooldowns = { ...(current.cooldowns || {}) };
                const lastFish =
                    Number(current.lastFish) ||
                    Number(cooldowns.fish) ||
                    0;
                const remaining = lastFish + FISH_COOLDOWN - now;

                if (remaining > 0) {
                    throw createError(
                        'Fishing cooldown active',
                        ErrorTypes.RATE_LIMIT,
                        `You need to rest before fishing again. Try again in **${Math.ceil(remaining / 1000)} seconds**.`,
                        { remaining, cooldownType: 'fish' }
                    );
                }

                const rod = inventoryDetails?.fishing_rod;
                const rodActive = isUsableRod(rod);
                const upgradeBonus = rodActive ? getCumulativeUpgradeBonus('fishing_rod', rod.itemState?.upgradeLevel) : 0;
                const catchChance = Math.min(0.96, 0.8 + (rodActive ? 0.1 + upgradeBonus : 0));
                const caught = Math.random() < catchChance;
                const fishId = caught ? chooseFish() : null;
                const fish = fishId ? getItemDefinition(fishId) : null;
                const inventory = { ...(current.inventory || {}) };

                if (fishId) {
                    inventory[fishId] = (Number(inventory[fishId]) || 0) + 1;
                }

                const inventoryStateChanges = [];
                if (
                    rodActive &&
                    rod.itemState.durability !== null &&
                    rod.itemState.durability !== undefined
                ) {
                    const nextDurability = Math.max(0, Number(rod.itemState.durability) - 1);
                    inventoryStateChanges.push({
                        itemId: 'fishing_rod',
                        patch: {
                            durability: nextDurability,
                            ...(nextDurability === 0 ? { equipped: false } : {}),
                        },
                    });
                }

                const receipt = {
                    caught,
                    fishId,
                    fishName: fish?.name || null,
                    fishEmoji: fish?.emoji || null,
                    rarity: fish?.rarity || null,
                    rodUsed: rodActive,
                    catchChance,
                    completedAt: now,
                };

                return {
                    metadata: {
                        ...current,
                        inventory,
                        lastFish: now,
                        cooldowns: { ...cooldowns, fish: now },
                        lastFishReceipt: receipt,
                    },
                    inventoryStateChanges,
                    result: receipt,
                };
            },
        });

        const result = outcome.result || {};
        const rodMessage = result.rodUsed
            ? '\n🎣 Your equipped Tidecaster Rod improved the catch chance and lost 1 durability.'
            : '\nNo equipped fishing rod bonus was active.';

        const embed = createEmbed({
            title: outcome.duplicate
                ? '🎣 Fishing Attempt Already Recorded'
                : result.caught
                    ? '🎣 Catch Added to Inventory!'
                    : '🎣 The Fish Got Away',
            description: result.caught
                ? `You caught **${result.fishEmoji || '🐟'} ${result.fishName || 'a fish'}**. It has been added to your inventory. Fish are never automatically sold.${rodMessage}`
                : `You felt a tug, but the fish slipped away. No item was consumed and no Crystals were deducted.${rodMessage}`,
            color: result.rarity
                ? getRarityColor(result.rarity)
                : result.caught ? 'success' : 'warning',
        }).addFields(
            {
                name: 'Pouch Balance',
                value: formatCurrency(outcome.balances.pouchBalance),
                inline: true,
            },
            {
                name: 'Next Fishing Trip',
                value: '15 seconds',
                inline: true,
            }
        );

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'fish' }),
};
