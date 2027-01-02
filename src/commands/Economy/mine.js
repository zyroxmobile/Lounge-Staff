import { SlashCommandBuilder } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import { getCumulativeUpgradeBonus } from '../../config/economy/itemCatalog.js';
import { changeBalanceWithMetadata } from '../../services/economyTransactionService.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const MINE_COOLDOWN = 15_000;
const BASE_MIN_REWARD = 400;
const BASE_MAX_REWARD = 1200;
const MINE_LOCATIONS = [
    'abandoned crystal vein',
    'deep cavern grotto',
    'obsidian fault line',
    'volcanic quartz chamber',
    'subterranean mineral trench',
];

function isUsableEquippedTool(record) {
    return Boolean(
        record &&
        record.itemState?.equipped === true &&
        (record.itemState.durability === null ||
            record.itemState.durability === undefined ||
            Number(record.itemState.durability) > 0)
    );
}

function durabilityChange(itemId, record) {
    if (!record || record.itemState?.durability === null ||
        record.itemState?.durability === undefined) return null;

    const next = Math.max(0, Number(record.itemState.durability) - 1);
    return {
        itemId,
        patch: {
            durability: next,
            ...(next === 0 ? { equipped: false } : {}),
        },
    };
}

export default {
    data: new SlashCommandBuilder()
        .setName('mine')
        .setDescription('Mine underground veins for Crystals'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const now = Date.now();
        const baseEarned = Math.floor(
            Math.random() * (BASE_MAX_REWARD - BASE_MIN_REWARD + 1)
        ) + BASE_MIN_REWARD;
        const location = MINE_LOCATIONS[Math.floor(Math.random() * MINE_LOCATIONS.length)];

        const transaction = await changeBalanceWithMetadata(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            amount: null,
            balanceType: 'pouch',
            direction: 'add',
            transactionType: 'mine_reward',
            description: `Mining reward at ${location}`,
            idempotencyKey: `mine:${interaction.id}`,

            metadataUpdater: (current, balances, inventory, inventoryDetails) => {
                const lastMine = Number(current.lastMine) || 0;
                const remaining = lastMine + MINE_COOLDOWN - now;

                if (remaining > 0) {
                    throw createError(
                        'Mining cooldown active',
                        ErrorTypes.RATE_LIMIT,
                        `Your mining tools are cooling down. Try again in **${Math.ceil(remaining / 1000)} seconds**.`,
                        { remaining, cooldownType: 'mine' }
                    );
                }

                const diamond = inventoryDetails?.diamond_pickaxe;
                const regular = inventoryDetails?.pickaxe;
                const hasDiamondPickaxe = isUsableEquippedTool(diamond);
                const hasPickaxe = !hasDiamondPickaxe && isUsableEquippedTool(regular);

                const selectedTool = hasDiamondPickaxe ? diamond : hasPickaxe ? regular : null;
                const upgradeBonus = selectedTool
                    ? getCumulativeUpgradeBonus(hasDiamondPickaxe ? 'diamond_pickaxe' : 'pickaxe', selectedTool.itemState?.upgradeLevel)
                    : 0;
                const baseMultiplier = hasDiamondPickaxe ? 2 : hasPickaxe ? 1.2 : 1;
                const multiplier = Math.min(hasDiamondPickaxe ? 2.15 : 1.35, baseMultiplier + upgradeBonus);
                const earned = Math.round(baseEarned * multiplier);

                const inventoryStateChanges = [];
                if (hasDiamondPickaxe) {
                    const change = durabilityChange('diamond_pickaxe', diamond);
                    if (change) inventoryStateChanges.push(change);
                } else if (hasPickaxe) {
                    const change = durabilityChange('pickaxe', regular);
                    if (change) inventoryStateChanges.push(change);
                }

                const receipt = {
                    earned,
                    location,
                    multiplier,
                    toolUsed: hasDiamondPickaxe
                        ? 'diamond_pickaxe'
                        : hasPickaxe ? 'pickaxe' : null,
                    completedAt: now,
                };

                return {
                    amount: earned,
                    direction: 'add',
                    balanceType: 'pouch',
                    metadata: {
                        ...current,
                        lastMine: now,
                        lastMineReceipt: receipt,
                    },
                    inventoryStateChanges,
                    result: receipt,
                };
            },
        });

        const result = transaction.result || {};
        const earned = Number(result.earned) || 0;
        const multiplierMessage = result.toolUsed
            ? `\n🛠️ Equipment bonus applied: +${Math.round(((result.multiplier || 1) - (result.toolUsed === 'diamond_pickaxe' ? 2 : 1.2)) * 100)}% upgrade benefit.`
            : '';

        const toolMessage = result.toolUsed
            ? `\n🛠️ Used **${result.toolUsed === 'diamond_pickaxe' ? 'Aether Pickaxe' : 'Crystal Pickaxe'}**.`
            : '\nNo equipped pickaxe bonus was active.';

        const embed = successEmbed(
            transaction.duplicate ? '⛏️ Mining Reward Already Recorded' : '⛏️ Mining Run Complete!',
            `You worked an **${result.location || location}** and extracted **${formatCurrency(earned)}** in Crystals!${multiplierMessage}${toolMessage}`
        ).addFields({
            name: 'New Pouch Balance',
            value: formatCurrency(transaction.balances?.pouchBalance ?? 0),
            inline: true,
        }).setFooter({ text: 'Next mining trip available in 15 seconds.' });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'mine' }),
};
