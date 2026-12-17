import { SlashCommandBuilder } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import EconomyService from '../../services/economyService.js';
import { getGuildConfig } from '../../services/config/guildConfig.js';
import { withErrorHandling } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const PREMIUM_BONUS_PERCENTAGE = 0.1;

export default {
    data: new SlashCommandBuilder()
        .setName('daily')
        .setDescription('Claim your daily Crystal reward and build your daily streak'),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const result = await EconomyService.claimDaily(client, interaction.guildId, interaction.user.id);

        const guildConfig = await getGuildConfig(client, interaction.guildId);
        const premiumRoleId = guildConfig?.premiumRoleId;
        const hasPremiumRole = Boolean(
            premiumRoleId &&
            interaction.member &&
            interaction.member.roles.cache.has(premiumRoleId)
        );

        let extraBonus = 0;
        let bonusNotes = '';

        if (result.streakBonus > 0) {
            bonusNotes += `\n🔥 **Streak Bonus (${result.streak}d):** +${formatCurrency(result.streakBonus)}`;
        }
        if (result.tierBonus > 0) {
            bonusNotes += `\n💼 **Job Tier Bonus:** +${formatCurrency(result.tierBonus)}`;
        }
        if (result.streakShieldUsed) {
            bonusNotes += `\n🛡️ **Streak Shield:** Protected your streak across a missed day!`;
        }
        if (hasPremiumRole) {
            extraBonus = Math.floor(result.earned * PREMIUM_BONUS_PERCENTAGE);
            if (extraBonus > 0) {
                await EconomyService.addMoney(client, interaction.guildId, interaction.user.id, extraBonus, 'daily_premium_bonus');
                bonusNotes += `\n👑 **VIP Role Bonus:** +${formatCurrency(extraBonus)}`;
            }
        }

        const totalEarned = result.earned + extraBonus;
        const newWallet = result.newWallet + extraBonus;

        const embed = successEmbed(
            '✅ Daily Crystals Claimed!',
            `You claimed **${formatCurrency(totalEarned)}** (Streak: **${result.streak} day${result.streak === 1 ? '' : 's'}**)!${bonusNotes}`
        )
            .addFields(
                {
                    name: 'Pouch Balance',
                    value: formatCurrency(newWallet),
                    inline: true,
                },
                {
                    name: 'Next Daily',
                    value: `<t:${Math.floor(result.nextClaimTime.getTime() / 1000)}:R>`,
                    inline: true,
                }
            )
            .setFooter({
                text: hasPremiumRole
                    ? 'Daily Streak Active • VIP Bonus Applied'
                    : 'Daily Streak Active • Keep claiming within 48h to build streaks',
            });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'daily' })
};
