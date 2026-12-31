import { SlashCommandBuilder } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import EconomyService from '../../services/economyService.js';
import { getGuildConfig } from '../../services/config/guildConfig.js';
import { withErrorHandling } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
    data: new SlashCommandBuilder()
        .setName('daily')
        .setDescription('Claim your daily Crystal reward and build your daily streak'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const guildConfig = await getGuildConfig(client, interaction.guildId);
        const premiumRoleId = guildConfig?.premiumRoleId;
        const hasPremiumRole = Boolean(
            premiumRoleId && interaction.member?.roles?.cache?.has(premiumRoleId)
        );

        const result = await EconomyService.claimDaily(
            client,
            interaction.guildId,
            interaction.user.id,
            {
                premiumBonusRate: hasPremiumRole ? 0.1 : 0,
                idempotencyKey: `daily:${interaction.id}`,
            }
        );

        const bonusNotes = [];
        if (result.streakBonus > 0) {
            bonusNotes.push(`🔥 **Streak Bonus (${result.streak}d):** +${formatCurrency(result.streakBonus)}`);
        }
        if (result.tierBonus > 0) {
            bonusNotes.push(`💼 **Job Tier Bonus:** +${formatCurrency(result.tierBonus)}`);
        }
        if (result.premiumBonus > 0) {
            bonusNotes.push(`👑 **VIP Role Bonus:** +${formatCurrency(result.premiumBonus)}`);
        }
        if (result.streakShieldUsed) {
            bonusNotes.push('🛡️ **Streak Shield:** Protected your streak across a missed day!');
        }

        const totalEarned = result.totalEarned || result.earned;
        const embed = successEmbed(
            result.duplicate ? '✅ Daily Claim Already Processed' : '✅ Daily Crystals Claimed!',
            `${result.duplicate ? 'This interaction was already processed. ' : 'You claimed '}` +
            `**${formatCurrency(totalEarned)}** (Streak: **${result.streak} day${result.streak === 1 ? '' : 's'}**)!` +
            (bonusNotes.length ? `\n${bonusNotes.join('\n')}` : '')
        ).addFields(
            {
                name: 'Pouch Balance',
                value: formatCurrency(result.newWallet),
                inline: true,
            },
            {
                name: 'Next Daily',
                value: `<t:${Math.floor(result.nextClaimTime.getTime() / 1000)}:R>`,
                inline: true,
            }
        ).setFooter({
            text: hasPremiumRole
                ? 'Daily Streak Active • VIP Bonus Applied'
                : 'Daily Streak Active • Keep claiming within 48h to build streaks',
        });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'daily' })
};
