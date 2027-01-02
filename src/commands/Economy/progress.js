import { SlashCommandBuilder } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { getEconomyProgress, syncEconomyTitleRole } from '../../services/economyProgressionService.js';
import { withErrorHandling } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const PAGE_SIZE = 5;

function progressBar(percent) {
    const filled = Math.max(0, Math.min(10, Math.round(percent / 10)));
    return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)}`;
}

export default {
    data: new SlashCommandBuilder()
        .setName('progress')
        .setDescription('View your separate Economy Level, title and persistent objectives')
        .addIntegerOption(option => option
            .setName('page')
            .setDescription('Objective page number')
            .setRequired(false)
            .setMinValue(1)),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;
        const data = await getEconomyProgress(client, interaction.guildId, interaction.user.id);
        const titleRole = await syncEconomyTitleRole(interaction.guild, interaction.member, data.level);
        const pageRequested = interaction.options.getInteger('page') || 1;
        const visible = data.objectives.filter((objective) => objective.unlockLevel <= data.level);
        const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
        const page = Math.min(pageRequested, pages);
        const slice = visible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
        const objectiveLines = slice.map((objective) => {
            const marker = objective.completed ? '✅' : '▫️';
            return `${marker} **${objective.title}** — ${objective.progress}/${objective.target}\n${objective.description}${objective.completed ? ` · +${objective.rewardXp} Economy XP` : ''}`;
        });
        const xpText = data.nextLevelXp > 0
            ? `${data.currentXp.toLocaleString()} / ${data.nextLevelXp.toLocaleString()} XP\n${progressBar(data.progressPercent)} ${data.progressPercent}%`
            : 'Maximum initial Economy Level reached.';
        const embed = createEmbed({
            title: `◈ Economy Level ${data.level} — ${data.title}`,
            description: `Your Economy Level is separate from Server Level and ordinary XP. It never decreases when you take a break.\n\n**Progress to next level**\n${xpText}`,
            color: 'primary',
        }).addFields(
            { name: 'Lifetime Economy XP', value: data.lifetimeXp.toLocaleString(), inline: true },
            { name: 'Net Worth Peak', value: `${Number(data.stats.netWorthPeak || 0).toLocaleString()} Crystals`, inline: true },
            { name: 'Completed Objectives', value: `${data.objectives.filter((objective) => objective.completed).length}/${data.objectives.length}`, inline: true },
            { name: 'Economy Title Role', value: titleRole.assigned ? 'Assigned' : titleRole.reason === 'not_configured' ? 'Title shown; optional role not configured' : titleRole.reason === 'role_hierarchy' ? 'Role is above the bot in the hierarchy' : titleRole.reason === 'role_missing' ? 'Configured role was not found' : 'Not assigned', inline: true },
            { name: `Objectives · Page ${page}/${pages}`, value: objectiveLines.join('\n\n').slice(0, 1024) || 'No objectives are currently unlocked.', inline: false },
        ).setFooter({ text: 'Economy progress is permanent. Use /work status for employment progress.' });
        await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
    }, { command: 'progress' }),
};
