import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import { changeBalanceWithMetadata } from '../../services/economyTransactionService.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const FISH_COOLDOWN = 45 * 60 * 1000;
const FISH_TYPES = [
    { id: 'fish_bass', name: 'Bass', emoji: '🐟', rarity: 'common', weight: 30 },
    { id: 'fish_salmon', name: 'Salmon', emoji: '🐟', rarity: 'common', weight: 25 },
    { id: 'fish_trout', name: 'Trout', emoji: '🐟', rarity: 'common', weight: 20 },
    { id: 'fish_tuna', name: 'Tuna', emoji: '🐠', rarity: 'uncommon', weight: 10 },
    { id: 'fish_swordfish', name: 'Swordfish', emoji: '🐠', rarity: 'uncommon', weight: 7 },
    { id: 'fish_octopus', name: 'Octopus', emoji: '🐙', rarity: 'rare', weight: 4 },
    { id: 'fish_lobster', name: 'Lobster', emoji: '🦞', rarity: 'rare', weight: 2 },
    { id: 'fish_shark', name: 'Shark', emoji: '🦈', rarity: 'epic', weight: 1.5 },
    { id: 'fish_whale', name: 'Whale', emoji: '🐋', rarity: 'legendary', weight: 0.5 },
];
const CATCH_MESSAGES = [
    'You cast your line into the crystal-clear waters...',
    'You wait patiently as your bobber floats...',
    'After a few minutes, the line begins to tug...',
    'The water ripples as something takes your bait...',
    'You reel in your catch with expert precision...',
];

function chooseFish() {
    const totalWeight = FISH_TYPES.reduce((sum, fish) => sum + fish.weight, 0);
    let roll = Math.random() * totalWeight;
    for (const fish of FISH_TYPES) {
        roll -= fish.weight;
        if (roll <= 0) return fish;
    }
    return FISH_TYPES[0];
}

export default {
    data: new SlashCommandBuilder()
        .setName('fish')
        .setDescription('Go fishing to catch aquatic life for your inventory'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const now = Date.now();
        const fish = chooseFish();
        const catchMessage = CATCH_MESSAGES[Math.floor(Math.random() * CATCH_MESSAGES.length)];
        const transaction = await changeBalanceWithMetadata(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            amount: null,
            direction: 'none',
            balanceType: 'pouch',
            transactionType: 'fish_catch',
            description: `Caught ${fish.name}`,
            idempotencyKey: `fish:${interaction.id}`,
            metadataUpdater: (current) => {
                const lastFish = Number(current.lastFish) || 0;
                const remaining = lastFish + FISH_COOLDOWN - now;
                if (remaining > 0) {
                    const minutes = Math.ceil(remaining / 60000);
                    throw createError(
                        'Fishing cooldown active',
                        ErrorTypes.RATE_LIMIT,
                        `You're too tired to fish right now. Rest for **${minutes}m** before fishing again.`,
                        { remaining, cooldownType: 'fish' }
                    );
                }
                const inventory = { ...(current.inventory || {}) };
                inventory[fish.id] = (Number(inventory[fish.id]) || 0) + 1;
                const receipt = { fishId: fish.id, fishName: fish.name, rarity: fish.rarity, caughtAt: now };
                return {
                    amount: 0,
                    direction: 'none',
                    metadata: { ...current, inventory, lastFish: now, lastFishReceipt: receipt },
                    result: receipt,
                };
            },
        });

        const rarityColors = {
            common: '#95A5A6',
            uncommon: '#2ECC71',
            rare: '#3498DB',
            epic: '#9B59B6',
            legendary: '#F1C40F',
        };
        const result = transaction.result || { fishName: fish.name, rarity: fish.rarity };
        const embed = createEmbed({
            title: transaction.duplicate ? '🎣 Catch Already Recorded' : '🎣 Fishing Success!',
            description: `${catchMessage}\n\nYou caught **${fish.emoji} ${result.fishName || fish.name}**. It has been added to your inventory. Fish are not automatically sold.`,
            color: rarityColors[result.rarity || fish.rarity],
        }).addFields(
            { name: 'Catch Rarity', value: (result.rarity || fish.rarity).charAt(0).toUpperCase() + (result.rarity || fish.rarity).slice(1), inline: true },
            { name: 'Pouch Balance', value: formatCurrency(transaction.balances?.pouchBalance ?? 0), inline: true },
        ).setFooter({ text: 'Next fishing trip available in 45 minutes.' });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'fish' })
};
