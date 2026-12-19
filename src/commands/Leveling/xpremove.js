// xpremove.js

import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import {
  getLevelingConfig,
  getUserLevelData,
  saveUserLevelData,
  getXpForLevel,
  getXpToNextLevel,
} from '../../services/leveling/leveling.js';
import { syncMemberLevelRoleRewards } from '../../services/leveling/xpSystem.js';
import { Mutex } from '../../utils/mutex.js';

export default {
  data: new SlashCommandBuilder()
    .setName('xpremove')
    .setDescription('Remove a specific amount of XP from a member')
    .addUserOption(option =>
      option
        .setName('user')
        .setDescription('The member to remove XP from')
        .setRequired(true)
    )
    .addIntegerOption(option =>
      option
        .setName('amount')
        .setDescription('Amount of XP to remove')
        .setMinValue(1)
        .setMaxValue(10000000)
        .setRequired(true)
    )
    .addBooleanOption(option =>
      option
        .setName('highest_only')
        .setDescription('Keep only the highest earned level reward role when syncing')
        .setRequired(false)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  category: 'Leveling',

  async execute(interaction, config, client) {
    await InteractionHelper.safeDefer(interaction);

    const levelingConfig = await getLevelingConfig(client, interaction.guildId);
    if (!levelingConfig.enabled) {
      await InteractionHelper.safeEditReply(interaction, {
        embeds: [
          new EmbedBuilder()
            .setColor('#E74C3C')
            .setDescription('The leveling system is currently disabled on this server.')
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const targetUser = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount', true);
    const highestOnly = interaction.options.getBoolean('highest_only') ?? false;

    if (targetUser.bot) {
      throw new TitanBotError(
        'Cannot remove XP from a bot',
        ErrorTypes.USER_INPUT,
        'Bots do not have XP.'
      );
    }

    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!member) {
      throw new TitanBotError(
        `Member ${targetUser.id} not found`,
        ErrorTypes.USER_INPUT,
        'Could not find that member in this server.'
      );
    }

    const lockKey = `leveling:${interaction.guildId}:${targetUser.id}`;
    const curveConfig = levelingConfig.curveConfig || null;
    const summary = await Mutex.runExclusive(lockKey, async () => {
      const levelData = await getUserLevelData(client, interaction.guildId, targetUser.id);
      const oldLevel = levelData.level;

      let remainingToRemove = amount;
      levelData.totalXp = Math.max(0, (levelData.totalXp || 0) - amount);

      while (remainingToRemove > 0) {
        if (levelData.xp >= remainingToRemove) {
          levelData.xp -= remainingToRemove;
          remainingToRemove = 0;
        } else if (levelData.level > 0) {
          remainingToRemove -= levelData.xp;
          levelData.level -= 1;
          levelData.xp = getXpForLevel(levelData.level, curveConfig);
        } else {
          levelData.xp = 0;
          remainingToRemove = 0;
        }
      }

      await saveUserLevelData(client, interaction.guildId, targetUser.id, levelData);

      return {
        oldLevel,
        level: levelData.level,
        xp: levelData.xp,
        totalXp: levelData.totalXp,
        xpNeeded: getXpToNextLevel(levelData.level, curveConfig),
      };
    });

    const roleSyncResult = await syncMemberLevelRoleRewards(
      interaction.guild,
      member,
      summary.level,
      levelingConfig,
      highestOnly
    );

    const embed = new EmbedBuilder()
      .setColor('#E67E22')
      .setTitle('XP Removed')
      .setDescription(`Removed **-${amount.toLocaleString()} XP** from ${member}.`)
      .addFields(
        { name: 'Level', value: summary.oldLevel !== summary.level ? `${summary.oldLevel} ➔ **${summary.level}**` : `${summary.level}`, inline: true },
        { name: 'Current XP', value: `${summary.xp.toLocaleString()} / ${summary.xpNeeded.toLocaleString()}`, inline: true },
        { name: 'Total XP', value: summary.totalXp.toLocaleString(), inline: true }
      );

    if (roleSyncResult?.failures?.length) {
      embed.addFields({
        name: 'Role Sync Warnings',
        value: roleSyncResult.failures.slice(0, 5).map((f) => `• ${f}`).join('\n'),
        inline: false,
      });
    }

    await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
  },
};
