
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
  getLevelingConfig,
  getUserLevelData,
  mutateUserLevelData,
  getXpForLevel,
  getXpToNextLevel,
} from '../../services/leveling/leveling.js';

import {
  syncMemberLevelRoleRewards,
} from '../../services/leveling/xpSystem.js';

import {
  Mutex,
} from '../../utils/mutex.js';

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
    .setName('xpremove')
    .setDescription('Remove a specific amount of XP from a member')

    .addUserOption((option) =>
      option
        .setName('user')
        .setDescription('The member to remove XP from')
        .setRequired(true)
    )

    .addIntegerOption((option) =>
      option
        .setName('amount')
        .setDescription('Amount of XP to remove')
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
        'Cannot remove XP from a bot',
        ErrorTypes.USER_INPUT,
        'Bots do not have XP.'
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

    const lockKey =
      `leveling:${interaction.guildId}:${targetUser.id}`;

    const curveConfig =
      levelingConfig.curveConfig || null;

    const summary = await Mutex.runExclusive(
      lockKey,
      async () => {
        let oldLevel = 0;

        const updated = await mutateUserLevelData(
          client,
          interaction.guildId,
          targetUser.id,
          (current) => {
            const next = { ...current };

            oldLevel = next.level;

            let remainingToRemove = amount;

            next.totalXp = Math.max(
              0,
              next.totalXp - amount
            );

            // Weekly and monthly XP represent historical earnings,
            // not the member's current lifetime XP balance.
            // Removing lifetime XP does not rewrite those metrics.

            while (remainingToRemove > 0) {
              if (next.xp >= remainingToRemove) {
                next.xp -= remainingToRemove;
                remainingToRemove = 0;
              } else if (next.level > 0) {
                remainingToRemove -= next.xp;

                next.level -= 1;

                next.xp = getXpForLevel(
                  next.level,
                  curveConfig
                );
              } else {
                next.xp = 0;
                remainingToRemove = 0;
              }
            }

            return next;
          }
        );

        return {
          oldLevel,
          level: updated.level,
          xp: updated.xp,
          totalXp: updated.totalXp,
          weeklyXp: updated.weeklyXp,
          monthlyXp: updated.monthlyXp,
          xpNeeded: getXpToNextLevel(
            updated.level,
            curveConfig
          ),
        };
      }
    );

    // Always reconcile reward roles after XP removal.
    // This also removes obsolete roles when the member drops below
    // the first configured reward level.
    const roleSyncResult =
      await syncMemberLevelRoleRewards(
        interaction.guild,
        member,
        summary.level,
        levelingConfig,
        highestOnly
      );

    const auditLines = [
      formatLogLine(
        'Moderator',
        `${interaction.user.tag} (${interaction.user.id})`
      ),
      formatLogLine(
        'Member',
        `${targetUser.tag} (${targetUser.id})`
      ),
      formatLogLine('Action', 'XP removed'),
      formatLogLine(
        'Amount',
        `-${amount.toLocaleString()} XP`
      ),
      formatLogLine(
        'Previous total',
        `${Number(before.totalXp || 0).toLocaleString()} XP`
      ),
      formatLogLine(
        'New total',
        `${Number(summary.totalXp || 0).toLocaleString()} XP`
      ),
      formatLogLine('Reason', reason),
    ];

    logger.info('[XP ADMIN AUDIT] XP removed', {
      guildId: interaction.guildId,
      moderatorId: interaction.user.id,
      targetUserId: targetUser.id,
      amount,
      previousTotalXp: before.totalXp,
      newTotalXp: summary.totalXp,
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
      .setColor('#E67E22')
      .setTitle('XP Removed')
      .setDescription(
        `Removed **-${amount.toLocaleString()} XP** from ${member}.`
      )
      .addFields(
        {
          name: 'Level',
          value:
            summary.oldLevel !== summary.level
              ? `${summary.oldLevel} ➔ **${summary.level}**`
              : `${summary.level}`,
          inline: true,
        },
        {
          name: 'Current XP',
          value: `${summary.xp.toLocaleString()} / ${summary.xpNeeded.toLocaleString()}`,
          inline: true,
        },
        {
          name: 'Total XP',
          value: summary.totalXp.toLocaleString(),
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
