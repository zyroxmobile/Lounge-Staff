
import {
  SlashCommandBuilder,
  EmbedBuilder,
  PermissionFlagsBits,
  MessageFlags,
} from 'discord.js';

import {
  TitanBotError,
  ErrorTypes,
} from '../../utils/errorHandler.js';

import {
  InteractionHelper,
} from '../../utils/interactionHelper.js';

import {
  addXp,
  syncMemberLevelRoleRewards,
} from '../../services/leveling/xpSystem.js';

import {
  getLevelingConfig,
  getUserLevelData,
} from '../../services/leveling/leveling.js';

import {
  logEvent,
} from '../../services/loggingService.js';

import {
  formatLogLine,
} from '../../utils/logging/logEmbeds.js';

import {
  logger,
} from '../../utils/logger.js';

export default {
  data: new SlashCommandBuilder()
    .setName('xpadd')
    .setDescription('Add a specific amount of XP to a member')

    .addUserOption((option) =>
      option
        .setName('user')
        .setDescription('The member to give XP to')
        .setRequired(true)
    )

    .addIntegerOption((option) =>
      option
        .setName('amount')
        .setDescription('Amount of XP to add')
        .setMinValue(1)
        .setMaxValue(10000000)
        .setRequired(true)
    )

    .addBooleanOption((option) =>
      option
        .setName('highest_only')
        .setDescription(
          'Keep only the highest earned level reward role when syncing'
        )
        .setRequired(false)
    )

    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription('Reason for this XP adjustment')
        .setMaxLength(300)
        .setRequired(false)
    )

    .setDefaultMemberPermissions(
      PermissionFlagsBits.ManageGuild
    )
    .setDMPermission(false),

  category: 'Leveling',

  async execute(interaction, config, client) {
    await InteractionHelper.safeDefer(
      interaction,
      { flags: MessageFlags.Ephemeral }
    );

    const levelingConfig = await getLevelingConfig(
      client,
      interaction.guildId
    );

    if (!levelingConfig.enabled) {
      await InteractionHelper.safeEditReply(interaction, {
        embeds: [
          new EmbedBuilder()
            .setColor('#E74C3C')
            .setDescription(
              'The leveling system is currently disabled on this server.'
            ),
        ],
        flags: MessageFlags.Ephemeral,
      });

      return;
    }

    const targetUser = interaction.options.getUser(
      'user',
      true
    );

    const amount = interaction.options.getInteger(
      'amount',
      true
    );

    const highestOnly =
      interaction.options.getBoolean('highest_only') ?? false;

    const reason =
      interaction.options.getString('reason')?.trim() ||
      'No reason provided';

    if (targetUser.bot) {
      throw new TitanBotError(
        'Cannot add XP to a bot',
        ErrorTypes.USER_INPUT,
        'Bots cannot earn XP.'
      );
    }

    const member = await interaction.guild.members
      .fetch(targetUser.id)
      .catch(() => null);

    if (!member) {
      throw new TitanBotError(
        `Member ${targetUser.id} not found`,
        ErrorTypes.USER_INPUT,
        'Could not find that member in this server.'
      );
    }

    const before = await getUserLevelData(
      client,
      interaction.guildId,
      targetUser.id
    );

    const result = await addXp(
      client,
      interaction.guild,
      member,
      amount,
      {
        source: 'admin',
        skipPipeline: true,
        highestOnly,
      }
    );

    if (!result) {
      throw new TitanBotError(
        'addXp returned null',
        ErrorTypes.INTERNAL,
        'Failed to add XP. Please try again.'
      );
    }

    // addXp synchronizes roles after a level-up.
    // Only run another sync if the level did not change.
    let roleSyncResult = result.roleSyncResult;

    if (!result.leveledUp) {
      roleSyncResult =
        await syncMemberLevelRoleRewards(
          interaction.guild,
          member,
          result.level,
          levelingConfig,
          highestOnly
        );
    }

    const auditLines = [
      formatLogLine(
        'Moderator',
        `${interaction.user.tag} (${interaction.user.id})`
      ),
      formatLogLine(
        'Member',
        `${targetUser.tag} (${targetUser.id})`
      ),
      formatLogLine('Action', 'XP added'),
      formatLogLine(
        'Amount',
        `+${amount.toLocaleString()} XP`
      ),
      formatLogLine(
        'Previous total',
        `${Number(before.totalXp || 0).toLocaleString()} XP`
      ),
      formatLogLine(
        'New total',
        `${Number(result.totalXp || 0).toLocaleString()} XP`
      ),
      formatLogLine('Reason', reason),
    ];

    logger.info('[XP ADMIN AUDIT] XP added', {
      guildId: interaction.guildId,
      moderatorId: interaction.user.id,
      targetUserId: targetUser.id,
      amount,
      previousTotalXp: before.totalXp,
      newTotalXp: result.totalXp,
      reason,
    });

    await logEvent({
      client,
      guildId: interaction.guildId,
      eventType: 'leveling.xp_admin_change',
      data: {
        title: 'Administrative XP Adjustment',
        lines: auditLines,
        userId: targetUser.id,
      },
    });

    const embed = new EmbedBuilder()
      .setColor('#2ECC71')
      .setTitle('XP Added')
      .setDescription(
        `Added **+${amount.toLocaleString()} XP** to ${member}.`
      )
      .addFields(
        {
          name: 'Level',
          value: result.leveledUp
            ? `${result.oldLevel} ➔ **${result.level}**`
            : `${result.level}`,
          inline: true,
        },
        {
          name: 'Current XP',
          value: `${result.xp.toLocaleString()} / ${result.xpNeeded.toLocaleString()}`,
          inline: true,
        },
        {
          name: 'Total XP',
          value: result.totalXp.toLocaleString(),
          inline: true,
        },
        {
          name: 'Reason',
          value: reason.slice(0, 1024),
          inline: false,
        }
      );

    if (roleSyncResult?.failures?.length) {
      embed.addFields({
        name: 'Role Sync Warnings',
        value: roleSyncResult.failures
          .slice(0, 5)
          .map(
            (failure) =>
              `• ${failure.reason || failure.error || 'Role sync failed'}`
          )
          .join('\n'),
        inline: false,
      });
    }

    await InteractionHelper.safeEditReply(
      interaction,
      { embeds: [embed] }
    );
  },
};
