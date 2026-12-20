import { getColor } from '../../../config/bot.js';
import {
    ActionRowBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ChannelSelectMenuBuilder,
    RoleSelectMenuBuilder,
    LabelBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    MessageFlags,
    EmbedBuilder,
} from 'discord.js';
import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { successEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { TitanBotError, ErrorTypes, replyUserError } from '../../../utils/errorHandler.js';
import {
    getLevelingConfig,
    saveLevelingConfig,
    normalizeRoleRewardRules,
    normalizeCurveConfig,
    XP_CURVES,
} from '../../../services/leveling/leveling.js';
import { botHasPermission } from '../../../utils/permissionGuard.js';
import { startDashboardSession } from '../../../utils/dashboardSession.js';

const EMERALD_COLOR = '#2ECC71';
const VALID_STACKING_POLICIES = ['highest', 'additive', 'multiplicative'];

function buildDashboardEmbed(cfg, guild) {
    const channel = cfg.levelUpChannel ? `<#${cfg.levelUpChannel}>` : '`Not set`';
    const xpMin = cfg.xpRange?.min ?? cfg.xpPerMessage?.min ?? 15;
    const xpMax = cfg.xpRange?.max ?? cfg.xpPerMessage?.max ?? 25;
    const cooldown = cfg.xpCooldown ?? 60;
    const rawMsg = cfg.levelUpMessage || '{user} has leveled up to level {level}!';
    const msgPreview = `\`${rawMsg.length > 60 ? rawMsg.substring(0, 60) + '…' : rawMsg}\``;

    const curve = normalizeCurveConfig(cfg.curveConfig || {});
    const curveSummary = `${curve.curve} (base ${curve.baseXp}, mult ${curve.multiplier}, step ${curve.linearStep}, cap ${curve.maxLevel ?? '∞'})`;

    const boosts = cfg.xpBoosts || {};
    const stackingPolicy = boosts.stackingPolicy || cfg.boostStackingPolicy || 'highest';
    const xpCap = boosts.maxXpPerAward ?? cfg.maxXpPerAward ?? 'None';
    const roleBoostCount = Object.keys(boosts.roles || cfg.roleMultipliers || {}).length;
    const channelBoostCount = Object.keys(boosts.channels || cfg.channelMultipliers || {}).length;
    const eventBoostCount = Array.isArray(boosts.events) ? boosts.events.length : 0;

    const reactionXpEnabled = cfg.reactionXp?.enabled !== false && cfg.sources?.reaction !== false;
    const voiceXpEnabled = cfg.voiceXp?.enabled !== false && cfg.sources?.voice !== false;

    const rules = normalizeRoleRewardRules(cfg.roleRewardRules, cfg.roleRewards);
    const rewardsValue = rules.length > 0
        ? rules
            .slice(0, 12)
            .map((r) => {
                const flags = [
                    r.stackable === false ? 'non-stackable' : 'stackable',
                    r.removePrevious ? 'removes-prev' : null,
                ].filter(Boolean).join(', ');
                return `Level **${r.level}** → <@&${r.roleId}> *(${flags})*`;
            })
            .join('\n')
        : '`None configured`';

    const ignoredChannels = cfg.ignoredChannels ?? [];
    const ignoredRoles = cfg.ignoredRoles ?? [];
    const ignoredChValue = ignoredChannels.length > 0 ? ignoredChannels.map(id => `<#${id}>`).join(', ') : '`None`';
    const ignoredRoValue = ignoredRoles.length > 0 ? ignoredRoles.map(id => `<@&${id}>`).join(', ') : '`None`';

    return new EmbedBuilder()
        .setTitle('⚡ Leveling System Dashboard')
        .setDescription(`Manage leveling settings for **${guild.name}**.\nSelect an option below to modify a setting.`)
        .setColor(getColor('info') || EMERALD_COLOR)
        .addFields(
            { name: 'Level-up Channel', value: channel, inline: true },
            { name: 'System Status', value: cfg.enabled ? '**Enabled**' : '**Disabled**', inline: true },
            { name: 'Announcements', value: cfg.announceLevelUp !== false ? '**Enabled**' : '**Disabled**', inline: true },
            { name: 'XP per Message', value: `\`${xpMin} – ${xpMax}\``, inline: true },
            { name: 'XP Cooldown', value: `\`${cooldown}s\``, inline: true },
            { name: 'XP Sources', value: `Reaction: **${reactionXpEnabled ? 'On' : 'Off'}** • Voice: **${voiceXpEnabled ? 'On' : 'Off'}**`, inline: true },
            { name: 'Progression Curve', value: `\`${curveSummary}\``, inline: false },
            { name: 'Boost Stacking & Caps', value: `Policy: **${stackingPolicy}** • Cap: **${xpCap}** • Rules: ${roleBoostCount} role, ${channelBoostCount} ch, ${eventBoostCount} event`, inline: false },
            { name: 'Level-up Message', value: msgPreview, inline: false },
            { name: 'Multi-Role Rewards', value: rewardsValue, inline: false },
            { name: 'Ignored Channels', value: ignoredChValue, inline: true },
            { name: 'Ignored Roles', value: ignoredRoValue, inline: true },
        )
        .setFooter({ text: 'Dashboard closes after 10 minutes of inactivity' })
        .setTimestamp();
}

function buildSelectMenu(guildId) {
    return new StringSelectMenuBuilder()
        .setCustomId(`level_cfg_${guildId}`)
        .setPlaceholder('Select a setting to configure...')
        .addOptions(
            new StringSelectMenuOptionBuilder()
                .setLabel('Change Level-up Channel')
                .setDescription('Set the channel where level-up notifications are sent')
                .setValue('channel')
                .setEmoji('📢'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Edit Level-up Message')
                .setDescription('Customise the message shown when a user levels up')
                .setValue('message')
                .setEmoji('💬'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Set XP Range')
                .setDescription('Set the minimum and maximum XP rewarded per message')
                .setValue('xp_range')
                .setEmoji('🎲'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Set XP Cooldown')
                .setDescription('Seconds between XP grants for the same user')
                .setValue('xp_cooldown')
                .setEmoji('⏱️'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Progression Curve (P3)')
                .setDescription('Configure linear, exponential, or flat XP curve & cap')
                .setValue('curve_config')
                .setEmoji('📈'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Boost Stacking & Cap (P1)')
                .setDescription('Set highest, additive, or multiplicative boost policy')
                .setValue('boost_policy')
                .setEmoji('🚀'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Add Role Reward Rule (P4)')
                .setDescription('Award a role at a level with stacking/removal options')
                .setValue('role_reward_add')
                .setEmoji('🏆'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Remove Role Reward')
                .setDescription('Remove a role reward rule from a specific level')
                .setValue('role_reward_remove')
                .setEmoji('🗑️'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Ignored Channels')
                .setDescription('Toggle channels where XP will not be awarded')
                .setValue('ignore_channels')
                .setEmoji('🚫'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Ignored Roles')
                .setDescription('Toggle roles that will not receive XP')
                .setValue('ignore_roles')
                .setEmoji('🚫'),
        );
}

function buildButtonRow(cfg, guildId, disabled = false) {
    const announceOn = cfg.announceLevelUp !== false;
    const systemOn = cfg.enabled !== false;
    const reactionOn = cfg.reactionXp?.enabled !== false && cfg.sources?.reaction !== false;
    const voiceOn = cfg.voiceXp?.enabled !== false && cfg.sources?.voice !== false;

    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`level_cfg_toggle_announce_${guildId}`)
            .setLabel('Announcements')
            .setStyle(announceOn ? ButtonStyle.Success : ButtonStyle.Danger)
            .setEmoji('📣')
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId(`level_cfg_toggle_system_${guildId}`)
            .setLabel('Leveling')
            .setStyle(systemOn ? ButtonStyle.Success : ButtonStyle.Danger)
            .setEmoji('⚡')
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId(`level_cfg_toggle_reaction_${guildId}`)
            .setLabel('Reaction XP')
            .setStyle(reactionOn ? ButtonStyle.Success : ButtonStyle.Secondary)
            .setEmoji('✨')
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId(`level_cfg_toggle_voice_${guildId}`)
            .setLabel('Voice XP')
            .setStyle(voiceOn ? ButtonStyle.Success : ButtonStyle.Secondary)
            .setEmoji('🎙️')
            .setDisabled(disabled),
    );
}

async function refreshDashboard(rootInteraction, cfg, guildId) {
    const selectMenu = buildSelectMenu(guildId);
    await InteractionHelper.safeEditReply(rootInteraction, {
        embeds: [buildDashboardEmbed(cfg, rootInteraction.guild)],
        components: [
            buildButtonRow(cfg, guildId),
            new ActionRowBuilder().addComponents(selectMenu),
        ],
    }).catch(() => {});
}

export default {
    prefixOnly: false,
    async execute(interaction, config, client) {
        try {
            const guildId = interaction.guild.id;
            const cfg = await getLevelingConfig(client, guildId);

            if (!cfg.configured) {
                throw new TitanBotError(
                    'Leveling system not configured',
                    ErrorTypes.CONFIGURATION,
                    'The leveling system has not been set up yet. Run `/level setup` first to configure it.',
                );
            }

            const buttonIds = new Set([
                `level_cfg_toggle_announce_${guildId}`,
                `level_cfg_toggle_system_${guildId}`,
                `level_cfg_toggle_reaction_${guildId}`,
                `level_cfg_toggle_voice_${guildId}`,
            ]);

            await startDashboardSession({
                interaction,
                embeds: [buildDashboardEmbed(cfg, interaction.guild)],
                components: [
                    buildButtonRow(cfg, guildId),
                    new ActionRowBuilder().addComponents(buildSelectMenu(guildId)),
                ],
                selectMenuId: `level_cfg_${guildId}`,
                buttonMatcher: (customId) => buttonIds.has(customId),
                onSelect: async (selectInteraction) => {
                    const selectedOption = selectInteraction.values[0];
                    switch (selectedOption) {
                        case 'channel':
                            await handleChannel(selectInteraction, interaction, cfg, guildId, client);
                            break;
                        case 'message':
                            await handleMessage(selectInteraction, interaction, cfg, guildId, client);
                            break;
                        case 'xp_range':
                            await handleXpRange(selectInteraction, interaction, cfg, guildId, client);
                            break;
                        case 'xp_cooldown':
                            await handleXpCooldown(selectInteraction, interaction, cfg, guildId, client);
                            break;
                        case 'curve_config':
                            await handleCurveConfig(selectInteraction, interaction, cfg, guildId, client);
                            break;
                        case 'boost_policy':
                            await handleBoostPolicy(selectInteraction, interaction, cfg, guildId, client);
                            break;
                        case 'role_reward_add':
                            await handleRoleRewardAdd(selectInteraction, interaction, cfg, guildId, client);
                            break;
                        case 'role_reward_remove':
                            await handleRoleRewardRemove(selectInteraction, interaction, cfg, guildId, client);
                            break;
                        case 'ignore_channels':
                            await handleIgnoreChannels(selectInteraction, interaction, cfg, guildId, client);
                            break;
                        case 'ignore_roles':
                            await handleIgnoreRoles(selectInteraction, interaction, cfg, guildId, client);
                            break;
                    }
                },
                onButton: async (btnInteraction) => {
                    await btnInteraction.deferUpdate().catch(() => null);

                    if (btnInteraction.customId === `level_cfg_toggle_announce_${guildId}`) {
                        cfg.announceLevelUp = cfg.announceLevelUp === false;
                        await saveLevelingConfig(client, guildId, cfg);
                        await btnInteraction.followUp({
                            embeds: [
                                successEmbed(
                                    '✅ Announcements Updated',
                                    `Level-up announcements are now **${cfg.announceLevelUp ? 'enabled' : 'disabled'}**.`,
                                ),
                            ],
                            flags: MessageFlags.Ephemeral,
                        });
                    } else if (btnInteraction.customId === `level_cfg_toggle_system_${guildId}`) {
                        const wasEnabled = cfg.enabled !== false;
                        cfg.enabled = !wasEnabled;
                        await saveLevelingConfig(client, guildId, cfg);
                        await btnInteraction.followUp({
                            embeds: [
                                successEmbed(
                                    '✅ System Updated',
                                    `The leveling system is now **${cfg.enabled ? 'enabled' : 'disabled'}**.${!cfg.enabled ? '\nUsers will not earn XP until the system is re-enabled.' : ''}`,
                                ),
                            ],
                            flags: MessageFlags.Ephemeral,
                        });
                    } else if (btnInteraction.customId === `level_cfg_toggle_reaction_${guildId}`) {
                        const current = cfg.reactionXp?.enabled !== false && cfg.sources?.reaction !== false;
                        cfg.reactionXp = { ...(cfg.reactionXp || {}), enabled: !current };
                        cfg.sources = { ...(cfg.sources || {}), reaction: !current };
                        await saveLevelingConfig(client, guildId, cfg);
                        await btnInteraction.followUp({
                            embeds: [
                                successEmbed(
                                    '✅ Reaction XP Updated',
                                    `Reaction XP is now **${!current ? 'enabled' : 'disabled'}**.`,
                                ),
                            ],
                            flags: MessageFlags.Ephemeral,
                        });
                    } else if (btnInteraction.customId === `level_cfg_toggle_voice_${guildId}`) {
                        const current = cfg.voiceXp?.enabled !== false && cfg.sources?.voice !== false;
                        cfg.voiceXp = { ...(cfg.voiceXp || {}), enabled: !current };
                        cfg.sources = { ...(cfg.sources || {}), voice: !current };
                        await saveLevelingConfig(client, guildId, cfg);
                        await btnInteraction.followUp({
                            embeds: [
                                successEmbed(
                                    '✅ Voice XP Updated',
                                    `Voice XP is now **${!current ? 'enabled' : 'disabled'}**.`,
                                ),
                            ],
                            flags: MessageFlags.Ephemeral,
                        });
                    }

                    await refreshDashboard(interaction, cfg, guildId);
                },
            });
        } catch (error) {
            if (error instanceof TitanBotError) throw error;
            logger.error('Unexpected error in level_dashboard:', error);
            throw new TitanBotError(
                `Level dashboard failed: ${error.message}`,
                ErrorTypes.UNKNOWN,
                'Failed to open the leveling dashboard.',
            );
        }
    },
};

async function handleCurveConfig(selectInteraction, rootInteraction, cfg, guildId, client) {
    const current = normalizeCurveConfig(cfg.curveConfig || {});

    const modal = new ModalBuilder()
        .setCustomId(`level_cfg_curve_${guildId}`)
        .setTitle('📈 Progression Curve Config');

    const curveInput = new TextInputBuilder()
        .setCustomId('curve_type')
        .setLabel('Curve (linear, exponential, flat)')
        .setStyle(TextInputStyle.Short)
        .setValue(current.curve)
        .setRequired(true);

    const baseXpInput = new TextInputBuilder()
        .setCustomId('base_xp')
        .setLabel('Base XP (min 10)')
        .setStyle(TextInputStyle.Short)
        .setValue(String(current.baseXp))
        .setRequired(true);

    const multiplierInput = new TextInputBuilder()
        .setCustomId('multiplier')
        .setLabel('Multiplier (e.g. 1.2 or 1.5)')
        .setStyle(TextInputStyle.Short)
        .setValue(String(current.multiplier))
        .setRequired(true);

    const linearStepInput = new TextInputBuilder()
        .setCustomId('linear_step')
        .setLabel('Linear step XP (min 10)')
        .setStyle(TextInputStyle.Short)
        .setValue(String(current.linearStep))
        .setRequired(true);

    const maxLevelInput = new TextInputBuilder()
        .setCustomId('max_level')
        .setLabel('Max level (0 or blank for unlimited)')
        .setStyle(TextInputStyle.Short)
        .setValue(current.maxLevel ? String(current.maxLevel) : '0')
        .setRequired(false);

    modal.addComponents(
        new ActionRowBuilder().addComponents(curveInput),
        new ActionRowBuilder().addComponents(baseXpInput),
        new ActionRowBuilder().addComponents(multiplierInput),
        new ActionRowBuilder().addComponents(linearStepInput),
        new ActionRowBuilder().addComponents(maxLevelInput),
    );

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i => i.customId === `level_cfg_curve_${guildId}` && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const rawCurve = submitted.fields.getTextInputValue('curve_type').trim().toLowerCase();
    if (!Object.values(XP_CURVES).includes(rawCurve)) {
        await replyUserError(submitted, {
            type: ErrorTypes.VALIDATION,
            message: 'Curve must be **linear**, **exponential**, or **flat**.',
        });
        return;
    }

    const baseXp = Number(submitted.fields.getTextInputValue('base_xp').trim());
    const multiplier = Number(submitted.fields.getTextInputValue('multiplier').trim());
    const linearStep = Number(submitted.fields.getTextInputValue('linear_step').trim());
    const rawMaxLevel = Number(submitted.fields.getTextInputValue('max_level').trim() || '0');

    if (
        !Number.isFinite(baseXp) || baseXp < 10 ||
        !Number.isFinite(multiplier) || multiplier < 0.1 ||
        !Number.isFinite(linearStep) || linearStep < 10 ||
        !Number.isFinite(rawMaxLevel) || rawMaxLevel < 0 || rawMaxLevel > 1000
    ) {
        await replyUserError(submitted, {
            type: ErrorTypes.VALIDATION,
            message: 'Check your numbers: Base XP >= 10, Multiplier >= 0.1, Linear step >= 10, Max level 0–1000.',
        });
        return;
    }

    const maxLevel = rawMaxLevel > 0 ? Math.floor(rawMaxLevel) : null;

    cfg.curveConfig = normalizeCurveConfig({
        curve: rawCurve,
        baseXp: Math.floor(baseXp),
        multiplier,
        linearStep: Math.floor(linearStep),
        maxLevel,
    });

    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [
            successEmbed(
                '📈 Progression Curve Updated',
                `Curve set to **${cfg.curveConfig.curve}** (base **${cfg.curveConfig.baseXp}**, mult **${cfg.curveConfig.multiplier}**, step **${cfg.curveConfig.linearStep}**, cap **${cfg.curveConfig.maxLevel ?? '∞'}**).`,
            ),
        ],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}

async function handleBoostPolicy(selectInteraction, rootInteraction, cfg, guildId, client) {
    const boosts = cfg.xpBoosts || {};
    const currentPolicy = boosts.stackingPolicy || cfg.boostStackingPolicy || 'highest';
    const currentCap = boosts.maxXpPerAward ?? cfg.maxXpPerAward ?? 0;

    const modal = new ModalBuilder()
        .setCustomId(`level_cfg_boost_policy_${guildId}`)
        .setTitle('🚀 Boost Stacking & Cap');

    const policyInput = new TextInputBuilder()
        .setCustomId('stacking_policy')
        .setLabel('Policy (highest, additive, multiplicative)')
        .setStyle(TextInputStyle.Short)
        .setValue(currentPolicy)
        .setRequired(true);

    const capInput = new TextInputBuilder()
        .setCustomId('max_xp_cap')
        .setLabel('Max XP per award (0 or blank for none)')
        .setStyle(TextInputStyle.Short)
        .setValue(String(currentCap || 0))
        .setRequired(false);

    modal.addComponents(
        new ActionRowBuilder().addComponents(policyInput),
        new ActionRowBuilder().addComponents(capInput),
    );

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i => i.customId === `level_cfg_boost_policy_${guildId}` && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const policy = submitted.fields.getTextInputValue('stacking_policy').trim().toLowerCase();
    if (!VALID_STACKING_POLICIES.includes(policy)) {
        await replyUserError(submitted, {
            type: ErrorTypes.VALIDATION,
            message: 'Policy must be **highest**, **additive**, or **multiplicative**.',
        });
        return;
    }

    const rawCap = Number(submitted.fields.getTextInputValue('max_xp_cap').trim() || '0');
    if (!Number.isFinite(rawCap) || rawCap < 0 || rawCap > 1000000) {
        await replyUserError(submitted, {
            type: ErrorTypes.VALIDATION,
            message: 'Max XP cap must be a number between **0** and **1,000,000**.',
        });
        return;
    }

    const maxXpPerAward = rawCap > 0 ? Math.floor(rawCap) : null;

    cfg.xpBoosts = {
        ...boosts,
        stackingPolicy: policy,
        maxXpPerAward,
    };
    cfg.boostStackingPolicy = policy;
    cfg.maxXpPerAward = maxXpPerAward;

    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [
            successEmbed(
                '🚀 Boost Settings Updated',
                `Stacking policy: **${policy}** • Max XP cap: **${maxXpPerAward ?? 'None'}**.`,
            ),
        ],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}

async function handleRoleRewardAdd(selectInteraction, rootInteraction, cfg, guildId, client) {
    const modal = new ModalBuilder()
        .setCustomId(`level_cfg_role_reward_add_${guildId}`)
        .setTitle('🏆 Add Role Reward Rule');

    const levelInput = new TextInputBuilder()
        .setCustomId('reward_level')
        .setLabel('Level (1–1000)')
        .setStyle(TextInputStyle.Short)
        .setValue('1')
        .setRequired(true);

    const stackableInput = new TextInputBuilder()
        .setCustomId('stackable')
        .setLabel('Stackable? (true or false)')
        .setStyle(TextInputStyle.Short)
        .setValue('true')
        .setRequired(true);

    const removePrevInput = new TextInputBuilder()
        .setCustomId('remove_previous')
        .setLabel('Remove previous level roles? (true or false)')
        .setStyle(TextInputStyle.Short)
        .setValue('false')
        .setRequired(true);

    const roleSelect = new RoleSelectMenuBuilder()
        .setCustomId('reward_role')
        .setPlaceholder('Select reward role...')
        .setMinValues(1)
        .setMaxValues(1)
        .setRequired(true);

    const roleLabel = new LabelBuilder()
        .setLabel('Reward Role')
        .setDescription('Role awarded when a member reaches that level')
        .setRoleSelectMenuComponent(roleSelect);

    modal.addComponents(
        new ActionRowBuilder().addComponents(levelInput),
        new ActionRowBuilder().addComponents(stackableInput),
        new ActionRowBuilder().addComponents(removePrevInput),
    );
    modal.addLabelComponents(roleLabel);

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i => i.customId === `level_cfg_role_reward_add_${guildId}` && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const level = parseInt(submitted.fields.getTextInputValue('reward_level').trim(), 10);
    if (isNaN(level) || level < 1 || level > 1000) {
        await replyUserError(submitted, {
            type: ErrorTypes.VALIDATION,
            message: 'Level must be a whole number between **1** and **1000**.',
        });
        return;
    }

    const roleId = submitted.fields.getField('reward_role').values[0];
    const stackable = submitted.fields.getTextInputValue('stackable').trim().toLowerCase() !== 'false';
    const removePrevious = submitted.fields.getTextInputValue('remove_previous').trim().toLowerCase() === 'true';

    const existingRules = normalizeRoleRewardRules(cfg.roleRewardRules, cfg.roleRewards);
    const filtered = existingRules.filter((r) => !(r.level === level && r.roleId === roleId));
    filtered.push({ level, roleId, stackable, removePrevious });

    cfg.roleRewardRules = normalizeRoleRewardRules(filtered, cfg.roleRewards);
    cfg.roleRewards = cfg.roleRewards ?? {};
    cfg.roleRewards[level] = roleId;
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [
            successEmbed(
                '🏆 Role Reward Rule Added',
                `<@&${roleId}> will be awarded at level **${level}** (${stackable ? 'stackable' : 'non-stackable'}${removePrevious ? ', removes previous roles' : ''}).`,
            ),
        ],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}

async function handleRoleRewardRemove(selectInteraction, rootInteraction, cfg, guildId, client) {
    const rules = normalizeRoleRewardRules(cfg.roleRewardRules, cfg.roleRewards);

    if (rules.length === 0) {
        await selectInteraction.deferUpdate();
        await replyUserError(selectInteraction, {
            type: ErrorTypes.USER_INPUT,
            message: 'There are no role rewards configured to remove.',
        });
        return;
    }

    const modal = new ModalBuilder()
        .setCustomId(`level_cfg_role_reward_remove_${guildId}`)
        .setTitle('🗑️ Remove Role Reward');

    const infoInput = new TextInputBuilder()
        .setCustomId('current_rewards')
        .setLabel('Current rewards (read-only)')
        .setStyle(TextInputStyle.Paragraph)
        .setValue(rules.map((r) => `Level ${r.level}: <@&${r.roleId}>`).join('\n'))
        .setRequired(false);

    const levelInput = new TextInputBuilder()
        .setCustomId('remove_level')
        .setLabel('Level to remove reward(s) from')
        .setStyle(TextInputStyle.Short)
        .setValue(String(rules[0].level))
        .setMaxLength(4)
        .setMinLength(1)
        .setRequired(true);

    modal.addComponents(
        new ActionRowBuilder().addComponents(infoInput),
        new ActionRowBuilder().addComponents(levelInput),
    );

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i => i.customId === `level_cfg_role_reward_remove_${guildId}` && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const rawLevel = submitted.fields.getTextInputValue('remove_level').trim();
    const level = parseInt(rawLevel, 10);

    const remaining = rules.filter((r) => r.level !== level);
    if (isNaN(level) || remaining.length === rules.length) {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: `No role reward is configured for level **${rawLevel}**.` });
        return;
    }

    cfg.roleRewardRules = remaining;
    if (cfg.roleRewards && cfg.roleRewards[level]) {
        delete cfg.roleRewards[level];
    }
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [successEmbed('Role Reward Removed', `Role reward rule(s) for level **${level}** have been removed.`)],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}

async function handleChannel(selectInteraction, rootInteraction, cfg, guildId, client) {
    const modal = new ModalBuilder()
        .setCustomId(`level_cfg_channel_modal_${guildId}`)
        .setTitle('📢 Change Level-up Channel');

    const channelSelect = new ChannelSelectMenuBuilder()
        .setCustomId('levelup_channel')
        .setPlaceholder('Select a text channel...')
        .setMinValues(1)
        .setMaxValues(1)
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true);

    const channelLabel = new LabelBuilder()
        .setLabel('Level-up Channel')
        .setDescription('Channel where level-up notifications will be sent')
        .setChannelSelectMenuComponent(channelSelect);

    modal.addLabelComponents(channelLabel);

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i => i.customId === `level_cfg_channel_modal_${guildId}` && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const channelId = submitted.fields.getField('levelup_channel').values[0];
    const channel = selectInteraction.guild.channels.cache.get(channelId);

    if (channel && !botHasPermission(channel, ['SendMessages', 'EmbedLinks'])) {
        await replyUserError(submitted, { type: ErrorTypes.PERMISSION, message: `I need **SendMessages** and **EmbedLinks** permissions in ${channel} to send level-up notifications.` });
        return;
    }

    cfg.levelUpChannel = channelId;
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [successEmbed('✅ Channel Updated', `Level-up notifications will now be sent in ${channel ?? `<#${channelId}>`}.`)],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}

async function handleIgnoreChannels(selectInteraction, rootInteraction, cfg, guildId, client) {
    const modal = new ModalBuilder()
        .setCustomId(`level_cfg_ignore_channels_${guildId}`)
        .setTitle('🚫 Ignored Channels');

    const channelSelect = new ChannelSelectMenuBuilder()
        .setCustomId('ignore_channel')
        .setPlaceholder('Select channels to toggle...')
        .setMinValues(1)
        .setMaxValues(10)
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true);

    const channelLabel = new LabelBuilder()
        .setLabel('Toggle Ignored Channels')
        .setDescription('Selected channels will be toggled — XP will not be awarded in them')
        .setChannelSelectMenuComponent(channelSelect);

    modal.addLabelComponents(channelLabel);

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i => i.customId === `level_cfg_ignore_channels_${guildId}` && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const selectedIds = submitted.fields.getField('ignore_channel').values;
    const ignoreSet = new Set(cfg.ignoredChannels ?? []);

    for (const id of selectedIds) {
        if (ignoreSet.has(id)) {
            ignoreSet.delete(id);
        } else {
            ignoreSet.add(id);
        }
    }

    cfg.ignoredChannels = Array.from(ignoreSet);
    await saveLevelingConfig(client, guildId, cfg);

    const list = cfg.ignoredChannels.length > 0
        ? cfg.ignoredChannels.map(id => `<#${id}>`).join(', ')
        : '`None`';

    await submitted.reply({
        embeds: [successEmbed('✅ Ignored Channels Updated', `XP will not be awarded in: ${list}`)],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}

async function handleIgnoreRoles(selectInteraction, rootInteraction, cfg, guildId, client) {
    const modal = new ModalBuilder()
        .setCustomId(`level_cfg_ignore_roles_${guildId}`)
        .setTitle('🚫 Ignored Roles');

    const roleSelect = new RoleSelectMenuBuilder()
        .setCustomId('ignore_role')
        .setPlaceholder('Select roles to toggle...')
        .setMinValues(1)
        .setMaxValues(10)
        .setRequired(true);

    const roleLabel = new LabelBuilder()
        .setLabel('Toggle Ignored Roles')
        .setDescription('Selected roles will be toggled — members with them will not earn XP')
        .setRoleSelectMenuComponent(roleSelect);

    modal.addLabelComponents(roleLabel);

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i => i.customId === `level_cfg_ignore_roles_${guildId}` && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const selectedIds = submitted.fields.getField('ignore_role').values;
    const ignoreSet = new Set(cfg.ignoredRoles ?? []);

    for (const id of selectedIds) {
        if (ignoreSet.has(id)) {
            ignoreSet.delete(id);
        } else {
            ignoreSet.add(id);
        }
    }

    cfg.ignoredRoles = Array.from(ignoreSet);
    await saveLevelingConfig(client, guildId, cfg);

    const list = cfg.ignoredRoles.length > 0
        ? cfg.ignoredRoles.map(id => `<@&${id}>`).join(', ')
        : '`None`';

    await submitted.reply({
        embeds: [successEmbed('✅ Ignored Roles Updated', `These roles will not earn XP: ${list}`)],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}

async function handleMessage(selectInteraction, rootInteraction, cfg, guildId, client) {
    const modal = new ModalBuilder()
        .setCustomId('level_cfg_message')
        .setTitle('💬 Edit Level-up Message')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('message_input')
                    .setLabel('Message ({user} and {level} are available)')
                    .setStyle(TextInputStyle.Paragraph)
                    .setValue(cfg.levelUpMessage || '{user} has leveled up to level {level}!')
                    .setMaxLength(500)
                    .setMinLength(1)
                    .setRequired(true)
                    .setPlaceholder('{user} has leveled up to level {level}!'),
            ),
        );

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i =>
                i.customId === 'level_cfg_message' && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const newMessage = submitted.fields.getTextInputValue('message_input').trim();

    if (!newMessage.includes('{user}') && !newMessage.includes('{level}')) {
        logger.warn(
            `Level-up message set without {user} or {level} placeholders in guild ${guildId}`,
        );
    }

    cfg.levelUpMessage = newMessage;
    await saveLevelingConfig(client, guildId, cfg);

    const preview = newMessage.replace('{user}', '@User').replace('{level}', '5');

    await submitted.reply({
        embeds: [
            successEmbed(
                '✅ Message Updated',
                `Level-up message saved.\n**Preview:** ${preview}`,
            ),
        ],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}

async function handleXpRange(selectInteraction, rootInteraction, cfg, guildId, client) {
    const currentMin = cfg.xpRange?.min ?? cfg.xpPerMessage?.min ?? 15;
    const currentMax = cfg.xpRange?.max ?? cfg.xpPerMessage?.max ?? 25;

    const modal = new ModalBuilder()
        .setCustomId('level_cfg_xp_range')
        .setTitle('Set XP Range per Message')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('xp_min_input')
                    .setLabel('Minimum XP (1–500)')
                    .setStyle(TextInputStyle.Short)
                    .setValue(String(currentMin))
                    .setMaxLength(3)
                    .setMinLength(1)
                    .setRequired(true)
                    .setPlaceholder('15'),
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('xp_max_input')
                    .setLabel('Maximum XP (1–500)')
                    .setStyle(TextInputStyle.Short)
                    .setValue(String(currentMax))
                    .setMaxLength(3)
                    .setMinLength(1)
                    .setRequired(true)
                    .setPlaceholder('25'),
            ),
        );

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i =>
                i.customId === 'level_cfg_xp_range' && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const rawMin = submitted.fields.getTextInputValue('xp_min_input').trim();
    const rawMax = submitted.fields.getTextInputValue('xp_max_input').trim();
    const newMin = parseInt(rawMin, 10);
    const newMax = parseInt(rawMax, 10);

    if (isNaN(newMin) || isNaN(newMax) || newMin < 1 || newMax < 1 || newMin > 500 || newMax > 500) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Both XP values must be whole numbers between **1** and **500**.' });
        return;
    }

    if (newMin > newMax) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Minimum XP cannot be greater than maximum XP.' });
        return;
    }

    cfg.xpRange = { min: newMin, max: newMax };
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [
            successEmbed(
                '✅ XP Range Updated',
                `Users will now earn between **${newMin}** and **${newMax}** XP per message.`,
            ),
        ],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}

async function handleXpCooldown(selectInteraction, rootInteraction, cfg, guildId, client) {
    const modal = new ModalBuilder()
        .setCustomId('level_cfg_cooldown')
        .setTitle('⏱️ Set XP Cooldown')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('cooldown_input')
                    .setLabel('Cooldown in seconds (0–3600)')
                    .setStyle(TextInputStyle.Short)
                    .setValue(String(cfg.xpCooldown ?? 60))
                    .setMaxLength(4)
                    .setMinLength(1)
                    .setRequired(true)
                    .setPlaceholder('60'),
            ),
        );

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i =>
                i.customId === 'level_cfg_cooldown' && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const raw = submitted.fields.getTextInputValue('cooldown_input').trim();
    const newCooldown = parseInt(raw, 10);

    if (isNaN(newCooldown) || newCooldown < 0 || newCooldown > 3600) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Cooldown must be a whole number between **0** and **3600** seconds.' });
        return;
    }

    cfg.xpCooldown = newCooldown;
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [
            successEmbed(
                '✅ Cooldown Updated',
                `XP cooldown set to **${newCooldown} second${newCooldown !== 1 ? 's' : ''}**.${newCooldown === 0 ? '\n> ⚠️ A cooldown of 0 means XP is granted on every message.' : ''}`,
            ),
        ],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, cfg, guildId);
}
