import { SlashCommandBuilder } from 'discord.js';
import { successEmbed, warningEmbed } from '../../utils/embeds.js';
import { getEconomyData, setEconomyData, formatCurrency } from '../../utils/economy.js';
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

        const userId = interaction.user.id;
        const guildId = interaction.guildId;
        const now = Date.now();

        const userData = await getEconomyData(client, guildId, userId);
        userData.cooldowns = userData.cooldowns || {};

        const lastScavenge = userData.cooldowns.scavenge || 0;
        if (now < lastScavenge + SCAVENGE_COOLDOWN) {
            const remaining = lastScavenge + SCAVENGE_COOLDOWN - now;
            const minutes = Math.ceil(remaining / (1000 * 60));
            throw createError(
                'Scavenge cooldown active',
                ErrorTypes.RATE_LIMIT,
                `The zones are picked clean right now. Check back in **${minutes}m**.`,
                { remaining, cooldownType: 'scavenge' }
            );
        }

        userData.cooldowns.scavenge = now;
        const zone = ZONES[Math.floor(Math.random() * ZONES.length)];

        if (Math.random() < 0.2) {
            await setEconomyData(client, guildId, userId, userData);
            return await InteractionHelper.safeEditReply(interaction, {
                embeds: [
                    warningEmbed(
                        '🔦 Nothing Left to Salvage',
                        `You searched the **${zone.name}**, but other members had already cleared out the area.`
                    )
                ]
            });
        }

        const found = Math.floor(Math.random() * (MAX_SHARDS - MIN_SHARDS + 1)) + MIN_SHARDS;
        userData.wallet = (userData.wallet || 0) + found;
        await setEconomyData(client, guildId, userId, userData);

        const embed = successEmbed(
            '🧭 Scavenge Complete!',
            `You explored the **${zone.name}** and recovered ${zone.find} worth **${formatCurrency(found)}**!`
        ).addFields({
            name: 'New Pouch Balance',
            value: formatCurrency(userData.wallet),
            inline: true,
        });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'scavenge' })
};
