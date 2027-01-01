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

const SCAVENGE_COOLDOWN = 40 * 60 * 1000;

const FINDS = [
    { id: 'stone_fragment', weight: 25 },
    { id: 'mossy_seed', weight: 23 },
    { id: 'old_coin', weight: 20 },
    { id: 'raw_quartz', weight: 15 },
    { id: 'lost_badge', weight: 10 },
    { id: 'polished_shard', weight: 6 },
    { id: 'ancient_token', weight: 1 },
];

function chooseFind() {
    const total = FINDS.reduce(
        (sum, find) => sum + find.weight,
        0
    );

    let roll = Math.random() * total;

    for (const find of FINDS) {
        roll -= find.weight;
        if (roll <= 0) return find.id;
    }

    return FINDS[0].id;
}

export default {
    data: new SlashCommandBuilder()
        .setName('scavenge')
        .setDescription('Quickly gather loose materials and forgotten items around the lounge'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const now = Date.now();
        const foundNothing = Math.random() < 0.18;
        const itemId = foundNothing ? null : chooseFind();

        const currencyAmount =
            !foundNothing && Math.random() < 0.12
                ? Math.floor(Math.random() * 401) + 100
                : 0;

        const item = itemId ? getItemDefinition(itemId) : null;

        const outcome = await applyEconomyOutcome(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            idempotencyKey: `scavenge:${interaction.id}`,
            transactionType: 'scavenge_reward',
            description: foundNothing
                ? 'Scavenge attempt: no find'
                : `Scavenge discovery: ${item.name}`,
            currencyAmount,

            metadataUpdater: (current) => {
                const cooldowns = { ...(current.cooldowns || {}) };

                const remaining =
                    (Number(cooldowns.scavenge) || 0) +
                    SCAVENGE_COOLDOWN -
                    now;

                if (remaining > 0) {
                    throw createError(
                        'Scavenge cooldown active',
                        ErrorTypes.RATE_LIMIT,
                        `The nearby areas need time to replenish. Try again in **${Math.ceil(remaining / 60000)} minutes**.`,
                        {
                            remaining,
                            cooldownType: 'scavenge',
                        }
                    );
                }

                const inventory = { ...(current.inventory || {}) };

                if (itemId) {
                    inventory[itemId] =
                        (Number(inventory[itemId]) || 0) + 1;
                }

                const receipt = {
                    found: !foundNothing,
                    itemId,
                    itemName: item?.name || null,
                    itemEmoji: item?.emoji || null,
                    rarity: item?.rarity || null,
                    currencyAmount,
                    completedAt: now,
                };

                return {
                    metadata: {
                        ...current,
                        inventory,
                        cooldowns: {
                            ...cooldowns,
                            scavenge: now,
                        },
                        lastScavengeReceipt: receipt,
                    },
                    result: receipt,
                };
            },
        });

        const result = outcome.result || {};

        const description = result.found
            ? `You recovered **${result.itemEmoji || '📦'} ${result.itemName || 'a useful item'}**. It has been added to your inventory.` +
              (result.currencyAmount
                  ? `\nYou also recovered **${formatCurrency(result.currencyAmount)}**.`
                  : '')
            : 'You searched the nearby lounge areas, but found nothing useful this time.';

        const embed = createEmbed({
            title: outcome.duplicate
                ? '🔦 Scavenge Already Recorded'
                : result.found
                    ? '🔦 Useful Find!'
                    : '🔦 Nothing Salvageable',
            description:
                `${description}` +
                (outcome.duplicate
                    ? '\n\nThis interaction was already processed.'
                    : ''),
            color: result.rarity
                ? getRarityColor(result.rarity)
                : result.found
                    ? 'success'
                    : 'warning',
        }).addFields({
            name: 'Pouch Balance',
            value: formatCurrency(outcome.balances.pouchBalance),
            inline: true,
        });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
        });
    }, { command: 'scavenge' }),
};
