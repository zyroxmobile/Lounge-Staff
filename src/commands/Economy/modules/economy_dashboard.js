import {
    ActionRowBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    UserSelectMenuBuilder,
    LabelBuilder,
    MessageFlags,
    ComponentType,
    EmbedBuilder,
} from 'discord.js';
import { getColor, BotConfig } from '../../../config/bot.js';
import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { successEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { TitanBotError, ErrorTypes, replyUserError } from '../../../utils/errorHandler.js';
import { pgConfig } from '../../../config/database/postgres.js';
import { addMoney, removeMoney } from '../../../utils/economy.js';

async function buildDashboardEmbed(guild, client) {
    const currencySymbol = BotConfig.economy.currency.symbol;
    const currencyName = BotConfig.economy.currency.name;
    const pool = client?.db?.pool;
    if (!pool || typeof pool.query !== 'function') {
        throw new TitanBotError(
            'PostgreSQL economy account pool unavailable',
            ErrorTypes.DATABASE,
            'The economy dashboard is temporarily unavailable because the database connection is unavailable.'
        );
    }

    const accountTable = pgConfig.tables.economy_accounts;
    const result = await pool.query(
        `SELECT COUNT(*)::bigint AS account_count,
                COALESCE(SUM(pouch_balance + bank_balance), 0)::numeric AS total_in_circulation
         FROM ${accountTable}
         WHERE guild_id = $1`,
        [guild.id]
    );
    const totalInCirculation = Number(result.rows[0]?.total_in_circulation || 0);
    const userCount = Number(result.rows[0]?.account_count || 0);
    const avgBalance = userCount > 0 ? Math.floor(totalInCirculation / userCount) : 0;

    return new EmbedBuilder()
        .setTitle('◈ Crystal Economy Dashboard')
        .setDescription(`Manage the economy system for **${guild.name}**.\nSelect an action below.`)
        .setColor(getColor('economy'))
        .addFields(
            { name: 'Total in Circulation', value: `\`${currencySymbol}${totalInCirculation.toLocaleString()}\``, inline: true },
            { name: 'Accounts', value: `\`${userCount.toLocaleString()}\``, inline: true },
            { name: 'Average Net Worth', value: `\`${currencySymbol}${avgBalance.toLocaleString()}\``, inline: true },
            { name: 'Currency Symbol', value: `\`${currencySymbol}\``, inline: true },
            { name: 'Currency Name', value: `\`${currencyName}\``, inline: true },
        )
        .setFooter({ text: 'Dashboard closes after 10 minutes of inactivity' })
        .setTimestamp();
}

function buildSelectMenu(guildId) {
    return new StringSelectMenuBuilder()
        .setCustomId(`economy_dashboard_${guildId}`)
        .setPlaceholder('Select an action...')
        .addOptions(
            new StringSelectMenuOptionBuilder()
                .setLabel('Add Crystals')
                .setDescription("Add Crystals to a user's pouch or bank")
                .setValue('add_currency')
                .setEmoji('💎'),
            new StringSelectMenuOptionBuilder()
                .setLabel('Remove Crystals')
                .setDescription("Remove Crystals from a user's pouch or bank")
                .setValue('remove_currency')
                .setEmoji('📉'),
        );
}

async function refreshDashboard(rootInteraction, guild, client) {
    const selectMenu = buildSelectMenu(guild.id);
    await InteractionHelper.safeEditReply(rootInteraction, {
        embeds: [await buildDashboardEmbed(guild, client)],
        components: [
            new ActionRowBuilder().addComponents(selectMenu),
        ],
    }).catch(() => {});
}

export default {
    prefixOnly: false,
    async execute(interaction, config, client) {
        try {
            const guild = interaction.guild;
            const selectMenu = buildSelectMenu(guild.id);
            const selectRow = new ActionRowBuilder().addComponents(selectMenu);

            await InteractionHelper.safeEditReply(interaction, {
                embeds: [await buildDashboardEmbed(guild, client)],
                components: [selectRow],
            });

            const collector = interaction.channel.createMessageComponentCollector({
                componentType: ComponentType.StringSelect,
                filter: i =>
                    i.user.id === interaction.user.id && i.customId === `economy_dashboard_${guild.id}`,
                time: 600_000,
            });

            collector.on('collect', async selectInteraction => {
                const selectedOption = selectInteraction.values[0];
                try {
                    if (selectedOption === 'add_currency') {
                        await handleAdjustCurrency(selectInteraction, interaction, guild, client, 'add');
                    } else if (selectedOption === 'remove_currency') {
                        await handleAdjustCurrency(selectInteraction, interaction, guild, client, 'remove');
                    }
                } catch (error) {
                    const errorMessage =
                        error instanceof TitanBotError
                            ? error.userMessage || 'An error occurred while processing your selection.'
                            : 'An unexpected error occurred while processing your request.';

                    if (!selectInteraction.replied && !selectInteraction.deferred) {
                        await selectInteraction.deferUpdate().catch(() => {});
                    }

                    await replyUserError(selectInteraction, {
                        type: ErrorTypes.UNKNOWN,
                        message: errorMessage,
                    }).catch(() => {});
                }
            });

            collector.on('end', async (_, reason) => {
                if (reason === 'time') {
                    const timeoutEmbed = new EmbedBuilder()
                        .setTitle('Dashboard Timed Out')
                        .setDescription('This dashboard has been closed due to inactivity. Run `/economy dashboard` again.')
                        .setColor(getColor('error'));

                    await InteractionHelper.safeEditReply(interaction, {
                        embeds: [timeoutEmbed],
                        components: [],
                    }).catch(() => {});
                }
            });
        } catch (error) {
            if (error instanceof TitanBotError) throw error;
            throw new TitanBotError(
                `Economy dashboard failed: ${error.message}`,
                ErrorTypes.UNKNOWN,
                'Failed to open the economy dashboard.',
            );
        }
    },
};

async function handleAdjustCurrency(selectInteraction, rootInteraction, guild, client, mode) {
    const isAdd = mode === 'add';
    const modal = new ModalBuilder()
        .setCustomId(`economy_${mode}_currency_${guild.id}`)
        .setTitle(isAdd ? 'Add Crystals' : 'Remove Crystals');

    const userSelect = new UserSelectMenuBuilder()
        .setCustomId('target_user')
        .setPlaceholder('Select a user...')
        .setMinValues(1)
        .setMaxValues(1)
        .setRequired(true);

    const userLabel = new LabelBuilder()
        .setLabel('Target User')
        .setDescription(`User to ${mode} Crystals ${isAdd ? 'to' : 'from'}`)
        .setUserSelectMenuComponent(userSelect);

    const amountInput = new TextInputBuilder()
        .setCustomId('amount')
        .setLabel(`Amount to ${mode}`)
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('100')
        .setMinLength(1)
        .setMaxLength(10)
        .setRequired(true);

    const typeInput = new TextInputBuilder()
        .setCustomId('type')
        .setLabel('Type (pouch or bank)')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('pouch')
        .setMinLength(1)
        .setMaxLength(6)
        .setRequired(true);

    modal.addLabelComponents(userLabel);
    modal.addComponents(
        new ActionRowBuilder().addComponents(amountInput),
        new ActionRowBuilder().addComponents(typeInput),
    );

    await selectInteraction.showModal(modal);

    const submitted = await selectInteraction
        .awaitModalSubmit({
            filter: i => i.customId === `economy_${mode}_currency_${guild.id}` && i.user.id === selectInteraction.user.id,
            time: 120_000,
        })
        .catch(() => null);

    if (!submitted) return;

    const userId = submitted.fields.getField('target_user').values[0];
    const amountText = submitted.fields.getTextInputValue('amount').trim();
    const amount = /^\d+$/.test(amountText) ? Number(amountText) : NaN;
    const type = submitted.fields.getTextInputValue('type').trim().toLowerCase();

    if (!Number.isSafeInteger(amount) || amount <= 0) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Amount must be a positive whole number within the safe numeric range.' });
        return;
    }

    if (type !== 'wallet' && type !== 'pouch' && type !== 'bank') {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Type must be either "pouch" or "bank".' });
        return;
    }

    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: 'The specified user is not in this server.' });
        return;
    }

    if (member.user.bot) {
        await replyUserError(submitted, { type: ErrorTypes.UNKNOWN, message: 'Bots do not have economy accounts.' });
        return;
    }

    const { newBalance } = isAdd
        ? await addMoney(client, guild.id, userId, amount, type, `economy-dashboard:${submitted.id}`)
        : await removeMoney(client, guild.id, userId, amount, type, `economy-dashboard:${submitted.id}`);

    const currencySymbol = BotConfig.economy.currency.symbol;

    await submitted.reply({
        embeds: [successEmbed(
            isAdd ? 'Crystals Added' : 'Crystals Removed',
            `Successfully ${isAdd ? 'added' : 'removed'} **${currencySymbol}${amount.toLocaleString()}** ${isAdd ? 'to' : 'from'} ${member.user.tag}'s ${type}.\n**New ${type === 'bank' ? 'Bank' : 'Pouch'} Balance:** ${currencySymbol}${newBalance.toLocaleString()}`
        )],
        flags: MessageFlags.Ephemeral,
    });

    await refreshDashboard(rootInteraction, guild, client);
}
