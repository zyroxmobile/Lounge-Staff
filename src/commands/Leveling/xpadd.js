// xpadd.js

import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { addXp } from '../../services/leveling/xpSystem.js';
import { getLevelingConfig } from '../../services/leveling/leveling.js';

export default {
  data: new SlashCommandBuilder()
    .setName('xpadd')
    .setDescription('Add a specific amount of XP to a member')
    .addUserOption(option =>
      option
        .setName('user')
        .setDescription('The member to give XP to')
        .setRequired(true)
    )
    .addIntegerOption(option =>
      option
        .setName('amount')
        .setDescription('Amount of XP to add')
        .setMinValue(1)
        .setMaxValue(10000000)
        .setRequired(true)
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

    if (targetUser.bot) {
      throw new TitanBotError(
        'Cannot add XP to a bot',
        ErrorTypes.USER_INPUT,
        'Bots cannot earn XP.'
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

    const result = await addXp(client, interaction.guild, member, amount);

    if (!result) {
      throw new TitanBotError(
        'addXp returned null',
        ErrorTypes.INTERNAL,
        'Failed to add XP. Please try again.'
      );
    }

    const embed = new EmbedBuilder()
      .setColor('#2ECC71')
      .setTitle('XP Added')
      .setDescription(`Added **+${amount.toLocaleString()} XP** to ${member}.`)
      .addFields(
        { name: 'Level', value: result.leveledUp ? `${result.oldLevel} ➔ **${result.level}**` : `${result.level}`, inline: true },
        { name: 'Current XP', value: `${result.xp.toLocaleString()} / ${result.xpNeeded.toLocaleString()}`, inline: true },
        { name: 'Total XP', value: result.totalXp.toLocaleString(), inline: true }
      );

    await InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
  },
};
