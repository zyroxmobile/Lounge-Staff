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

const COOLDOWN_MS = 15 * 1000;

const DISCOVERIES = [
    { itemId: 'stone_fragment', weight: 35 },
    { itemId: 'mossy_seed', weight: 28 },
    { itemId: 'raw_quartz', weight: 18 },
    { itemId: 'old_coin', weight: 10 },
    { itemId: 'fossil_fragment', weight: 7 },
    { itemId: 'ancient_token', weight: 2 },
];

function chooseDiscovery() {
    const total = DISCOVERIES.reduce(
        (sum, entry) => sum + entry.weight,
        0
    );

    let roll = Math.random() * total;

    for (const entry of DISCOVERIES) {
        roll -= entry.weight;
        if (roll <= 0) return entry.itemId;
    }

    return DISCOVERIES[0].itemId;
}

export default {
    data: new SlashCommandBuilder()
        .setName('dig')
        .setDescription('Dig for useful materials, fossils and buried discoveries'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const now = Date.now();
        const foundNothing = Math.random() < 0.12;
        const itemId = foundNothing ? null : chooseDiscovery();

        const crystalBonus = !foundNothing && Math.random() < 0.18
            ? Math.floor(Math.random() * 701) + 300
            : 0;

        const outcome = await applyEconomyOutcome(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            idempotencyKey: `dig:${interaction.id}`,
            transactionType: 'dig_reward',
            description: foundNothing
                ? 'Dig attempt: no discovery'
                : `Dig discovery: ${itemId}`,
            currencyAmount: crystalBonus,

            metadataUpdater: (current) => {
                const cooldowns = { ...(current.cooldowns || {}) };

                const remaining =
                    (Number(cooldowns.dig) || 0) +
                    COOLDOWN_MS -
                    now;

                if (remaining > 0) {
                    throw createError(
                        'Dig cooldown active',
                        ErrorTypes.RATE_LIMIT,
                        `Your digging tools need a short rest. Try again in **${Math.ceil(remaining / 1000)} seconds**.`,
                        {
                            remaining,
                            cooldownType: 'dig',
                        }
                    );
                }

                const inventory = { ...(current.inventory || {}) };

                if (itemId) {
                    inventory[itemId] =
                        (Number(inventory[itemId]) || 0) + 1;
                }

                const item = itemId
                    ? getItemDefinition(itemId)
                    : null;

                const receipt = {
                    itemId,
                    itemName: item?.name || null,
                    itemEmoji: item?.emoji || null,
                    rarity: item?.rarity || null,
                    crystalBonus,
                    foundNothing,
                    completedAt: now,
                };

                return {
                    metadata: {
                        ...current,
                        inventory,
                        cooldowns: {
                            ...cooldowns,
                            dig: now,
                        },
                        lastDigReceipt: receipt,
                    },
                    result: receipt,
                };
            },
        });

        const result = outcome.result || {};

        const description = result.foundNothing
            ? 'You dug carefully, but this patch of ground held no useful discovery.'
            : `You uncovered **${result.itemEmoji || '📦'} ${result.itemName || 'a discovery'}**. It has been added to your inventory.`;

        const details = result.crystalBonus > 0
            ? `\n\nYou also recovered **${formatCurrency(result.crystalBonus)}**.`
            : '';

        const embed = createEmbed({
            title: outcome.duplicate
                ? '🪓 Dig Already Recorded'
                : result.foundNothing
                    ? '🪓 Nothing Found'
                    : '🪓 Discovery Found!',
            description:
                `${description}${details}` +
                (outcome.duplicate
                    ? '\n\nThis interaction was already processed.'
                    : ''),
            color: result.rarity
                ? getRarityColor(result.rarity)
                : result.foundNothing
                    ? 'warning'
                    : 'success',
        }).addFields({
            name: 'Pouch Balance',
            value: formatCurrency(outcome.balances.pouchBalance),
            inline: true,
        });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
        });
    }, { command: 'dig' }),
};
