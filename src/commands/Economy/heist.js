import { SlashCommandBuilder } from 'discord.js';
import { successEmbed, warningEmbed } from '../../utils/embeds.js';
import { getEconomyData, setEconomyData, formatCurrency } from '../../utils/economy.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const HEIST_COOLDOWN = 60 * 60 * 1000;
const JAIL_TIME = 90 * 60 * 1000;
const FINE_RATE = 0.2;

const OPERATIONS = [
    { id: 'pickpocket', name: 'Pouch Pickpocket', min: 150, max: 550, risk: 0.3, targetCap: 0.15 },
    { id: 'vault-breach', name: 'Vault Lock Bypass', min: 600, max: 2200, risk: 0.45, targetCap: 0.2 },
    { id: 'data-raid', name: 'Relay Data Raid', min: 1500, max: 5000, risk: 0.6, targetCap: 0.25 },
    { id: 'crystal-heist', name: 'Aether Core Heist', min: 3500, max: 12000, risk: 0.72, targetCap: 0.3 },
];

export default {
    data: new SlashCommandBuilder()
        .setName('heist')
        .setDescription('Run a high-risk operation—solo or targeting a rival member')
        .addStringOption(option =>
            option
                .setName('operation')
                .setDescription('Choose the risk tier and operation type')
                .setRequired(true)
                .addChoices(
                    { name: 'Pouch Pickpocket (Low Risk)', value: 'pickpocket' },
                    { name: 'Vault Lock Bypass (Moderate Risk)', value: 'vault-breach' },
                    { name: 'Relay Data Raid (High Risk)', value: 'data-raid' },
                    { name: 'Aether Core Heist (Extreme Risk)', value: 'crystal-heist' },
                )
        )
        .addUserOption(option =>
            option
                .setName('target')
                .setDescription('Optional rival member to siphon Crystals from')
                .setRequired(false)
        ),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const userId = interaction.user.id;
        const guildId = interaction.guildId;
        const now = Date.now();

        const userData = await getEconomyData(client, guildId, userId);
        userData.cooldowns = userData.cooldowns || {};
        userData.inventory = userData.inventory || {};

        const lastHeist = userData.cooldowns.heist || 0;
        const isJailed = userData.jailedUntil && userData.jailedUntil > now;

        if (isJailed) {
            const minutesLeft = Math.ceil((userData.jailedUntil - now) / (1000 * 60));
            throw createError(
                'Currently locked down',
                ErrorTypes.RATE_LIMIT,
                `Security still has you in lockdown for **${minutesLeft}m**.`,
                { jailTimeRemaining: userData.jailedUntil - now }
            );
        }

        if (now < lastHeist + HEIST_COOLDOWN) {
            const minutesLeft = Math.ceil((lastHeist + HEIST_COOLDOWN - now) / (1000 * 60));
            throw createError(
                'Heist cooldown active',
                ErrorTypes.RATE_LIMIT,
                `Lay low for **${minutesLeft}m** before starting another operation.`,
                { remaining: lastHeist + HEIST_COOLDOWN - now, cooldownType: 'heist' }
            );
        }

        const opChoice = interaction.options.getString('operation').toLowerCase();
        const op = OPERATIONS.find(o => o.id === opChoice);
        if (!op) {
            throw createError('Invalid operation', ErrorTypes.VALIDATION, 'Select a valid operation.');
        }

        const targetUser = interaction.options.getUser('target');
        if (targetUser) {
            if (targetUser.id === userId) {
                throw createError('Cannot target self', ErrorTypes.VALIDATION, 'You cannot target yourself.');
            }
            if (targetUser.bot) {
                throw createError('Cannot target bot', ErrorTypes.VALIDATION, 'Bots do not carry Crystals.');
            }
        }

        userData.cooldowns.heist = now;

        if (targetUser) {
            const targetData = await getEconomyData(client, guildId, targetUser.id);
            targetData.inventory = targetData.inventory || {};

            if ((targetData.wallet || 0) < 400) {
                await setEconomyData(client, guildId, userId, userData);
                throw createError(
                    'Target too low on Crystals',
                    ErrorTypes.VALIDATION,
                    `**${targetUser.username}** needs at least **${formatCurrency(400)}** in their pouch to be a valid target.`,
                    { targetWallet: targetData.wallet || 0 }
                );
            }

            if ((targetData.inventory.personal_safe || 0) > 0) {
                await setEconomyData(client, guildId, userId, userData);
                return await InteractionHelper.safeEditReply(interaction, {
                    embeds: [
                        warningEmbed(
                            '🛡️ Safe Blocked Operation',
                            `**${targetUser.username}** has a **Reinforced Crystal Safe**, blocking your attempt.`
                        )
                    ]
                });
            }

            const success = Math.random() > op.risk;
            if (success) {
                const stolen = Math.max(1, Math.min(targetData.wallet, Math.floor(targetData.wallet * op.targetCap)));
                userData.wallet = (userData.wallet || 0) + stolen;
                targetData.wallet = Math.max(0, (targetData.wallet || 0) - stolen);

                await setEconomyData(client, guildId, userId, userData);
                await setEconomyData(client, guildId, targetUser.id, targetData);

                const embed = successEmbed(
                    `🕵️ ${op.name} Succeeded!`,
                    `You siphoned **${formatCurrency(stolen)}** from **${targetUser.username}**!`
                ).addFields(
                    { name: 'Your Pouch', value: formatCurrency(userData.wallet), inline: true },
                    { name: `${targetUser.username}'s Pouch`, value: formatCurrency(targetData.wallet), inline: true }
                );
                return await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
            }

            const fine = Math.min(userData.wallet || 0, Math.floor((userData.wallet || 0) * FINE_RATE));
            userData.wallet = Math.max(0, (userData.wallet || 0) - fine);
            userData.jailedUntil = now + JAIL_TIME;
            await setEconomyData(client, guildId, userId, userData);

            const embed = warningEmbed(
                `🚨 ${op.name} Caught!`,
                `Security caught you targeting **${targetUser.username}**! You paid a **${formatCurrency(fine)}** fine and entered lockdown for 90 minutes.`
            );
            return await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
        }

        const isSuccess = Math.random() > op.risk;
        if (isSuccess) {
            const earned = Math.floor(Math.random() * (op.max - op.min + 1)) + op.min;
            userData.wallet = (userData.wallet || 0) + earned;
            await setEconomyData(client, guildId, userId, userData);

            const embed = successEmbed(
                `🕶️ ${op.name} Complete!`,
                `You pulled off **${op.name}** and secured **${formatCurrency(earned)}**!`
            ).addFields({ name: 'New Pouch Balance', value: formatCurrency(userData.wallet), inline: true });

            return await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
        }

        const avgHaul = Math.floor((op.min + op.max) / 2);
        const fine = Math.min(userData.wallet || 0, Math.floor(avgHaul * FINE_RATE));
        userData.wallet = Math.max(0, (userData.wallet || 0) - fine);
        userData.jailedUntil = now + JAIL_TIME;
        await setEconomyData(client, guildId, userId, userData);

        const embed = warningEmbed(
            `🚔 ${op.name} Failed!`,
            `You were caught during **${op.name}**, fined **${formatCurrency(fine)}**, and placed in lockdown for 90 minutes.`
        );
        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'heist' })
};
