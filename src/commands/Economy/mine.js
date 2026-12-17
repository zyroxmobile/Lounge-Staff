import { SlashCommandBuilder } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { getEconomyData, setEconomyData, formatCurrency } from '../../utils/economy.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const MINE_COOLDOWN = 60 * 60 * 1000;
const BASE_MIN_REWARD = 400;
const BASE_MAX_REWARD = 1200;
const PICKAXE_MULTIPLIER = 1.2;
const DIAMOND_PICKAXE_MULTIPLIER = 2.0;

const MINE_LOCATIONS = [
    'abandoned crystal vein',
    'deep cavern grotto',
    'obsidian fault line',
    'volcanic quartz chamber',
    'subterranean mineral trench',
];

export default {
    data: new SlashCommandBuilder()
        .setName('mine')
        .setDescription('Mine underground veins for Crystals'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const userId = interaction.user.id;
        const guildId = interaction.guildId;
        const now = Date.now();

        const userData = await getEconomyData(client, guildId, userId);
        userData.inventory = userData.inventory || {};

        const lastMine = userData.lastMine || 0;
        const hasDiamondPickaxe = (userData.inventory.diamond_pickaxe || 0) > 0;
        const hasPickaxe = (userData.inventory.pickaxe || 0) > 0;

        if (now < lastMine + MINE_COOLDOWN) {
            const remaining = lastMine + MINE_COOLDOWN - now;
            const hours = Math.floor(remaining / (1000 * 60 * 60));
            const minutes = Math.floor((remaining % (1000 * 60 * 60)) / (1000 * 60));

            throw createError(
                'Mining cooldown active',
                ErrorTypes.RATE_LIMIT,
                `Your pickaxe is cooling down. Wait **${hours}h ${minutes}m** before mining again.`,
                { remaining, cooldownType: 'mine' }
            );
        }

        const baseEarned = Math.floor(Math.random() * (BASE_MAX_REWARD - BASE_MIN_REWARD + 1)) + BASE_MIN_REWARD;
        let finalEarned = baseEarned;
        let multiplierMessage = '';

        if (hasDiamondPickaxe) {
            finalEarned = Math.round(baseEarned * DIAMOND_PICKAXE_MULTIPLIER);
            multiplierMessage = '\n💎 **Aether Pickaxe Bonus: +100%**';
        } else if (hasPickaxe) {
            finalEarned = Math.round(baseEarned * PICKAXE_MULTIPLIER);
            multiplierMessage = '\n⛏️ **Crystal Pickaxe Bonus: +20%**';
        }

        const location = MINE_LOCATIONS[Math.floor(Math.random() * MINE_LOCATIONS.length)];

        userData.wallet = (userData.wallet || 0) + finalEarned;
        userData.lastMine = now;
        await setEconomyData(client, guildId, userId, userData);

        const embed = successEmbed(
            '⛏️ Mining Run Complete!',
            `You worked an **${location}** and extracted **${formatCurrency(finalEarned)}** worth of Crystals!${multiplierMessage}`
        ).addFields({
            name: 'New Pouch Balance',
            value: formatCurrency(userData.wallet),
            inline: true,
        }).setFooter({ text: 'Next mining trip available in 1 hour.' });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'mine' })
};
