import { SlashCommandBuilder } from 'discord.js';
import { successEmbed, warningEmbed } from '../../utils/embeds.js';
import { formatCurrency } from '../../utils/economy.js';
import EconomyService from '../../services/economyService.js';
import { withErrorHandling } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { botConfig } from '../../config/bot.js';

const WORK_COOLDOWN = botConfig.economy?.cooldowns?.work ?? EconomyService.WORK_COOLDOWN;

export default {
    data: new SlashCommandBuilder()
        .setName('work')
        .setDescription('Complete a job shift to earn Crystals, build streaks, and get promoted')
        .addStringOption(option =>
            option
                .setName('shift')
                .setDescription('Choose a shift type (defaults to current time-of-day shift)')
                .setRequired(false)
                .addChoices(
                    { name: 'Standard Shift (1.0x pay, +1 shift)', value: 'standard' },
                    { name: 'Night Shift (1.25x pay, +1 shift)', value: 'night' },
                    { name: 'Rush Shift (1.4x pay, +2 shifts)', value: 'rush' }
                )
        ),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const shiftChoice = interaction.options.getString('shift') || undefined;
        const result = await EconomyService.completeWorkShift(
            client,
            interaction.guildId,
            interaction.user.id,
            {
                shiftType: shiftChoice,
                cooldownMs: WORK_COOLDOWN,
                idempotencyKey: `work:${interaction.id}`,
            }
        );

        let statusNotes = '';
        if (result.laptopBonusApplied) statusNotes += '\n💻 **Ops Terminal Laptop:** +50% Crystal payout!';
        if (result.usedConsumable) statusNotes += '\n🎟️ **Overtime Shift Pass:** Used 1 pass to bypass cooldown.';
        if (result.streakShieldSavedDemotion) statusNotes += '\n🛡️ **Streak Shield:** Protected your job tier from a missed-shift demotion!';
        if (result.promoted) statusNotes += `\n🎉 **PROMOTED!** You advanced to **Tier ${result.tier} — ${result.tierTitle}**!`;
        if (result.demoted) statusNotes += `\n⚠️ **DEMOTED:** You moved to **Tier ${result.tier} — ${result.tierTitle}** (${result.demotionReason}).`;

        const progressValue =
            result.shiftsNeeded && result.daysNeeded
                ? `${result.shiftsCompleted}/${result.shiftsNeeded} shifts • ${result.shiftDays}/${result.daysNeeded} days`
                : `Max Tier (${result.shiftsCompleted} shifts • ${result.shiftDays} days)`;

        const embedBuilder = result.demoted ? warningEmbed : successEmbed;
        const embed = embedBuilder(
            `💼 ${result.shiftLabel} Complete`,
            `You worked as **${result.jobRole}** (*Tier ${result.tier}: ${result.tierTitle}*) and earned **${formatCurrency(result.earned)}**!${statusNotes}`
        )
            .addFields(
                {
                    name: 'Pouch Balance',
                    value: formatCurrency(result.newWallet),
                    inline: true,
                },
                {
                    name: 'Promotion Progress',
                    value: progressValue,
                    inline: true,
                },
                {
                    name: 'Next Shift',
                    value: `<t:${Math.floor(result.nextWorkTimestamp / 1000)}:R>`,
                    inline: true,
                }
            )
            .setFooter({
                text: `Requested by ${interaction.user.tag}`,
                iconURL: interaction.user.displayAvatarURL(),
            });

        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'work' })
};
