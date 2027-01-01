import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';

import {
    getItemDefinition,
    getRarityColor,
} from '../../config/economy/itemCatalog.js';

import { applyEconomyOutcome } from '../../services/economyItemService.js';

import {
    withErrorHandling,
    createError,
    ErrorTypes,
} from '../../utils/errorHandler.js';

import { InteractionHelper } from '../../utils/interactionHelper.js';

const FISH_COOLDOWN = 45 * 60 * 1000;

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
    const total = FISH_IDS.reduce(
        (sum, fish) => sum + fish.weight,
        0
    );

    let roll = Math.random() * total;

    for (const fish of FISH_IDS) {
        roll -= fish.weight;
        if (roll <= 0) return fish.id;
    }

    return FISH_IDS[0].id;
}

export default {
    data: new SlashCommandBuilder()
        .setName('fish')
        .setDescription('Go fishing and add your catch to your inventory'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const now = Date.now();
        const caught = Math.random() < 0.8;
        const fishId = caught ? chooseFish() : null;
        const fish = fishId ? getItemDefinition(fishId) : null;

        const outcome = await applyEconomyOutcome(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            idempotencyKey: `fish:${interaction.id}`,
            transactionType: 'fish_catch',
            description: caught
                ? `Caught ${fish.name}`
                : 'Fishing attempt: no catch',
            currencyAmount: 0,

            metadataUpdater: (current) => {
                const cooldowns = { ...(current.cooldowns || {}) };

                const lastFish =
                    Number(current.lastFish) ||
                    Number(cooldowns.fish) ||
                    0;

                const remaining =
                    lastFish + FISH_COOLDOWN - now;

                if (remaining > 0) {
                    throw createError(
                        'Fishing cooldown active',
                        ErrorTypes.RATE_LIMIT,
                        `You need to rest before fishing again. Try again in **${Math.ceil(remaining / 60000)} minutes**.`,
                        {
                            remaining,
                            cooldownType: 'fish',
                        }
                    );
                }

                const inventory = { ...(current.inventory || {}) };

                if (fishId) {
                    inventory[fishId] =
                        (Number(inventory[fishId]) || 0) + 1;
                }

                const receipt = {
                    caught,
                    fishId,
                    fishName: fish?.name || null,
                    fishEmoji: fish?.emoji || null,
                    rarity: fish?.rarity || null,
                    completedAt: now,
                };

                return {
                    metadata: {
                        ...current,
                        inventory,
                        lastFish: now,
                        cooldowns: {
                            ...cooldowns,
                            fish: now,
                        },
                        lastFishReceipt: receipt,
                    },
                    result: receipt,
                };
            },
        });

        const result = outcome.result || {};

        const embed = createEmbed({
            title: outcome.duplicate
                ? '🎣 Fishing Attempt Already Recorded'
                : result.caught
                    ? '🎣 Catch Added to Inventory!'
                    : '🎣 The Fish Got Away',
            description: result.caught
                ? `You caught **${result.fishEmoji || '🐟'} ${result.fishName || 'a fish'}**. It has been added to your inventory. Fish are never automatically sold.`
                : 'You felt a tug, but the fish slipped away. No item was consumed and no Crystals were deducted.',
            color: result.rarity
                ? getRarityColor(result.rarity)
                : result.caught
                    ? 'success'
                    : 'warning',
        }).addFields(
            {
                name: 'Pouch Balance',
                value: formatCurrency(outcome.balances.pouchBalance),
                inline: true,
            },
            {
                name: 'Next Fishing Trip',
                value: '45 minutes',
                inline: true,
            }
        );

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
        });
    }, { command: 'fish' }),
};
