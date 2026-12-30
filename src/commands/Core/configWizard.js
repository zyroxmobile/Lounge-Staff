
import {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    MessageFlags,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
} from 'discord.js';

import { InteractionHelper } from '../../utils/interactionHelper.js';
import {
    createEmbed,
    successEmbed,
    infoEmbed,
    warningEmbed,
} from '../../utils/embeds.js';
import {
    replyUserError,
    ErrorTypes,
} from '../../utils/errorHandler.js';
import {
    getGuildConfig,
    setConfigValue,
} from '../../services/config/guildConfig.js';
import ConfigService from '../../services/config/configService.js';
import { logger } from '../../utils/logger.js';
import {
    botConfig,
    getCommandPrefix,
} from '../../config/bot.js';

const WIZARD_BUTTON_ID = 'config_wizard';
const PREFIX_SELECT_ID = 'config_prefix';
const activeWizardSessions = new Set();

function getBotPresenceText() {
    const activity = botConfig.presence?.activities?.[0];

    if (!activity?.name) {
        return '`Not configured`';
    }

    return `**${activity.name}**`;
}

function getThemeColorLines() {
    const colors = botConfig.embeds.colors;

    return [
        `Primary: \`${colors.primary}\``,
        `Success: \`${colors.success}\``,
        `Warning: \`${colors.warning}\``,
        `Error: \`${colors.error}\``,
    ].join('\n');
}

function buildDashboardEmbed(config, guild) {
    return createEmbed({
        title: '⚙️ Server Configuration',
        description: `Core settings for **${guild.name}**. Configure the server prefix or run the setup wizard.`,
        color: 'info',
        fields: [
            {
                name: '⌨️ Server Prefix',
                value: `\`${config.prefix || getCommandPrefix()}\``,
                inline: true,
            },
            {
                name: '💚 Bot Status',
                value: getBotPresenceText(),
                inline: true,
            },
            {
                name: '🎨 Embed Theme',
                value: getThemeColorLines(),
                inline: false,
            },
            {
                name: '⚡ Command Access',
                value: 'Use `/commands dashboard` to enable or disable commands and subcommands.',
                inline: false,
            },
            {
                name: config.setupWizardCompleted
                    ? '✅ Setup'
                    : '📝 Setup',
                value: config.setupWizardCompleted
                    ? 'Setup wizard completed. You can run it again whenever needed.'
                    : 'The setup wizard has not been completed yet.',
                inline: false,
            },
        ],
        footer: 'Dashboard closes after 10 minutes of inactivity',
    });
}

function buildComponents(config, guildId) {
    const buttonRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${WIZARD_BUTTON_ID}:${guildId}`)
            .setLabel(
                config.setupWizardCompleted
                    ? 'Re-run Setup Wizard'
                    : 'Start Setup Wizard',
            )
            .setEmoji('📝')
            .setStyle(
                config.setupWizardCompleted
                    ? ButtonStyle.Secondary
                    : ButtonStyle.Success,
            ),
    );

    const selectRow = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`${PREFIX_SELECT_ID}:${guildId}`)
            .setPlaceholder('Select a setting to edit...')
            .addOptions(
                new StringSelectMenuOptionBuilder()
                    .setLabel('Server Prefix')
                    .setDescription('Change the text command prefix')
                    .setValue('prefix')
                    .setEmoji('⌨️'),
            ),
    );

    return [buttonRow, selectRow];
}

async function refreshDashboard(interaction, guildId) {
    const config = await getGuildConfig(interaction.client, guildId);

    await InteractionHelper.safeEditReply(interaction, {
        embeds: [buildDashboardEmbed(config, interaction.guild)],
        components: buildComponents(config, guildId),
    });
}

async function showPrefixModal(interaction, guildId) {
    const modal = new ModalBuilder()
        .setCustomId(`config_prefix_modal:${guildId}`)
        .setTitle('Update Server Prefix');

    const input = new TextInputBuilder()
        .setCustomId('value')
        .setLabel('New prefix (1-10 characters, no spaces)')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMinLength(1)
        .setMaxLength(10);

    modal.addComponents(
        new ActionRowBuilder().addComponents(input),
    );

    await interaction.showModal(modal);
}

async function handlePrefixModal(interaction, guildId) {
    const submitted = await interaction.awaitModalSubmit({
        filter: (modal) =>
            modal.customId === `config_prefix_modal:${guildId}` &&
            modal.user.id === interaction.user.id,
        time: 120_000,
    }).catch(() => null);

    if (!submitted) return;

    try {
        const prefix = submitted.fields
            .getTextInputValue('value')
            .trim();

        if (
            !prefix ||
            prefix.length > 10 ||
            /\s/.test(prefix)
        ) {
            throw new Error(
                'Prefix must contain 1-10 characters and no spaces.',
            );
        }

        await ConfigService.updateSetting(
            interaction.client,
            guildId,
            'prefix',
            prefix,
            submitted.user.id,
        );

        await submitted.reply({
            embeds: [
                successEmbed(
                    'Configuration Updated',
                    `Server prefix set to \`${prefix}\`.`,
                ),
            ],
            flags: MessageFlags.Ephemeral,
        });

        await refreshDashboard(interaction, guildId);
    } catch (error) {
        logger.error('Config prefix update error:', error);

        await replyUserError(submitted, {
            type: ErrorTypes.CONFIGURATION,
            message: error.message || 'Failed to update the server prefix.',
        }).catch(() => {});
    }
}

async function askPrefix(dmChannel, userId, currentPrefix) {
    await dmChannel.send({
        embeds: [
            createEmbed({
                title: 'Setup Question 1/1',
                description: [
                    'What command prefix should this server use?',
                    '',
                    `Current prefix: \`${currentPrefix}\``,
                    '',
                    'Reply with your new prefix.',
                    'Type `skip` to keep the current prefix or `cancel` to stop.',
                ].join('\n'),
                color: 'primary',
            }),
        ],
    });

    const collected = await dmChannel.awaitMessages({
        filter: (message) =>
            message.author.id === userId &&
            !message.author.bot,
        max: 1,
        time: 180_000,
    }).catch(() => null);

    if (!collected?.size) {
        return { cancelled: true };
    }

    const answer = collected.first().content.trim();

    if (answer.toLowerCase() === 'cancel') {
        return { cancelled: true };
    }

    if (answer.toLowerCase() === 'skip') {
        return { skipped: true };
    }

    if (
        !answer ||
        answer.length > 10 ||
        /\s/.test(answer)
    ) {
        await dmChannel.send({
            embeds: [
                warningEmbed(
                    'Invalid Prefix',
                    'A prefix must contain 1-10 characters and cannot contain spaces. Run the wizard again to retry.',
                ),
            ],
        });

        return { cancelled: true };
    }

    return { value: answer };
}

async function runSetupWizard(
    buttonInteraction,
    config,
    guild,
    client,
    rootInteraction,
) {
    const user = buttonInteraction.user;

    if (activeWizardSessions.has(user.id)) {
        await buttonInteraction.followUp({
            embeds: [
                warningEmbed(
                    'Setup Already Running',
                    'You already have a setup wizard running in your DMs.',
                ),
            ],
            flags: MessageFlags.Ephemeral,
        }).catch(() => {});

        return;
    }

    activeWizardSessions.add(user.id);

    try {
        let dmChannel;

        try {
            dmChannel = await user.createDM();

            await dmChannel.send({
                embeds: [
                    infoEmbed(
                        'Setup Wizard',
                        'Answer the setup question in this DM. Type `skip` to keep the current setting or `cancel` to stop.',
                    ),
                ],
            });
        } catch (error) {
            logger.warn('Failed to open setup wizard DM:', error);

            await replyUserError(buttonInteraction, {
                type: ErrorTypes.USER_INPUT,
                message: 'I could not send you a DM. Enable direct messages from server members and try again.',
            }).catch(() => {});

            return;
        }

        await buttonInteraction.followUp({
            embeds: [
                infoEmbed(
                    'Setup Wizard Started',
                    'Check your DMs for the setup question.',
                ),
            ],
            flags: MessageFlags.Ephemeral,
        }).catch(() => {});

        const result = await askPrefix(
            dmChannel,
            user.id,
            config.prefix || getCommandPrefix(),
        );

        if (result.cancelled) {
            await dmChannel.send({
                embeds: [
                    warningEmbed(
                        'Setup Cancelled',
                        'The setup wizard was stopped. No further changes were made.',
                    ),
                ],
            });

            return;
        }

        if (result.value) {
            await ConfigService.updateSetting(
                client,
                guild.id,
                'prefix',
                result.value,
                user.id,
            );

            await dmChannel.send({
                embeds: [
                    successEmbed(
                        'Prefix Saved',
                        `Server prefix saved as \`${result.value}\`.`,
                    ),
                ],
            });
        } else {
            await dmChannel.send({
                embeds: [
                    infoEmbed(
                        'Skipped',
                        'The existing server prefix was kept.',
                    ),
                ],
            });
        }

        await setConfigValue(
            client,
            guild.id,
            'setupWizardCompleted',
            true,
        );

        await dmChannel.send({
            embeds: [
                successEmbed(
                    'Setup Complete',
                    'The configuration wizard has finished.',
                ),
            ],
        });

        await refreshDashboard(rootInteraction, guild.id);
    } catch (error) {
        logger.error('Setup wizard error:', error);

        await buttonInteraction.followUp({
            embeds: [
                warningEmbed(
                    'Setup Error',
                    'The setup wizard could not finish. Please try again.',
                ),
            ],
            flags: MessageFlags.Ephemeral,
        }).catch(() => {});
    } finally {
        activeWizardSessions.delete(user.id);
    }
}

export default {
    slashOnly: true,

    data: new SlashCommandBuilder()
        .setName('configwizard')
        .setDescription('Open the server configuration dashboard and setup wizard')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .setDMPermission(false),

    category: 'Core',

    async execute(interaction) {
        try {
            if (
                !interaction.memberPermissions?.has(
                    PermissionFlagsBits.ManageGuild,
                )
            ) {
                return replyUserError(interaction, {
                    type: ErrorTypes.PERMISSION,
                    message: 'You need the **Manage Server** permission to use this command.',
                });
            }

            const deferred = await InteractionHelper.safeDefer(
                interaction,
                { flags: MessageFlags.Ephemeral },
            );

            if (!deferred) return;

            const config = await getGuildConfig(
                interaction.client,
                interaction.guildId,
            );

            await InteractionHelper.safeEditReply(interaction, {
                embeds: [
                    buildDashboardEmbed(config, interaction.guild),
                ],
                components: buildComponents(config, interaction.guildId),
            });

            const replyMessage = await interaction
                .fetchReply()
                .catch(() => null);

            if (!replyMessage) return;

            const collector = replyMessage.createMessageComponentCollector({
                filter: (component) =>
                    component.user.id === interaction.user.id &&
                    component.customId.endsWith(`:${interaction.guildId}`),
                time: 600_000,
            });

            collector.on('collect', async (component) => {
                try {
                    if (component.isButton()) {
                        await component.deferUpdate();

                        if (
                            component.customId.startsWith(
                                `${WIZARD_BUTTON_ID}:`,
                            )
                        ) {
                            const latestConfig = await getGuildConfig(
                                interaction.client,
                                interaction.guildId,
                            );

                            await runSetupWizard(
                                component,
                                latestConfig,
                                interaction.guild,
                                interaction.client,
                                interaction,
                            );
                        }

                        return;
                    }

                    if (component.isStringSelectMenu()) {
                        await showPrefixModal(
                            component,
                            interaction.guildId,
                        );

                        await handlePrefixModal(
                            component,
                            interaction.guildId,
                        );
                    }
                } catch (error) {
                    logger.error('Configuration dashboard interaction error:', error);

                    await replyUserError(component, {
                        type: ErrorTypes.UNKNOWN,
                        message: 'Failed to process your selection. Please try again.',
                    }).catch(() => {});
                }
            });

            collector.on('end', async () => {
                await InteractionHelper.safeEditReply(interaction, {
                    components: [],
                }).catch(() => {});
            });
        } catch (error) {
            logger.error('Config command error:', error);

            await replyUserError(interaction, {
                type: ErrorTypes.CONFIGURATION,
                message: 'Failed to open the configuration dashboard. Please try again.',
            }).catch(() => {});
        }
    },
};
