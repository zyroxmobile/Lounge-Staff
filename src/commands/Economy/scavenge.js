import { SlashCommandBuilder } from 'discord.js';
import { successEmbed, warningEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import { changeBalanceWithMetadata } from '../../services/economyTransactionService.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const SCAVENGE_COOLDOWN = 40 * 60 * 1000;
const MIN_SHARDS = 120;
const MAX_SHARDS = 650;
const ZONES = [
    { name: 'Crystal Conservatory', find: 'a cluster of raw prism shards' },
    { name: 'Old Server Rack Alley', find: 'an uncollected maintenance stash' },
    { name: 'Sunken Lounge Fountain', find: 'glinting coins and crystal dust' },
    { name: 'Neon Rooftop Deck', find: 'a forgotten event token cache' },
];

export default {
    data: new SlashCommandBuilder()
        .setName('scavenge')
        .setDescription('Scavenge lounge zones for stray Crystals and hidden caches'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const now = Date.now();
        const zone = ZONES[Math.floor(Math.random() * ZONES.length)];
        const foundNothing = Math.random() < 0.2;
        const found = foundNothing ? 0 : Math.floor(Math.random() * (MAX_SHARDS - MIN_SHARDS + 1)) + MIN_SHARDS;
        const transaction = await changeBalanceWithMetadata(client, {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            amount: null,
            balanceType: 'pouch',
            direction: 'add',
            transactionType: 'scavenge_reward',
            description: foundNothing ? 'Scavenge attempt: nothing found' : `Scavenge reward at ${zone.name}`,
            idempotencyKey: `scavenge:${interaction.id}`,
            metadataUpdater: (current) => {
                const cooldowns = { ...(current.cooldowns || {}) };
                const lastScavenge = Number(cooldowns.scavenge) || 0;
                const remaining = lastScavenge + SCAVENGE_COOLDOWN - now;
                if (remaining > 0) {
                    throw createError(
                        'Scavenge cooldown active',
                        ErrorTypes.RATE_LIMIT,
                        `The zones are picked clean right now. Check back in **${Math.ceil(remaining / 60000)}m**.`,
                        { remaining, cooldownType: 'scavenge' }
                    );
                }
                cooldowns.scavenge = now;
                const receipt = { found, zone: zone.name, find: zone.find, completedAt: now };
                return {
                    amount: found,
                    direction: found > 0 ? 'add' : 'none',
                    balanceType: 'pouch',
                    metadata: { ...current, cooldowns, lastScavengeReceipt: receipt },
                    result: receipt,
                };
            },
        });

        const result = transaction.result || { found, zone: zone.name, find: zone.find };
        if (!result.found) {
            await InteractionHelper.safeEditReply(interaction, {
                embeds: [warningEmbed(
                    '🔦 Nothing Left to Salvage',
                    `You searched the **${result.zone || zone.name}**, but other members had already cleared out the area.`
                )],
            });
            return;
        }

        const embed = successEmbed(
            transaction.duplicate ? '🧭 Scavenge Reward Already Recorded' : '🧭 Scavenge Complete!',
            `You explored the **${result.zone || zone.name}** and recovered ${result.find || zone.find} worth **${formatCurrency(result.found)}**!`
        ).addFields({
            name: 'New Pouch Balance',
            value: formatCurrency(transaction.balances?.pouchBalance ?? 0),
            inline: true,
        });
        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'scavenge' })
};
