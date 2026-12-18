import {
  SlashCommandBuilder,
  EmbedBuilder,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  AttachmentBuilder,
} from 'discord.js';
import { logger } from '../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import {
  getUserLevelData,
  getLevelingConfig,
  getXpForLevel,
  getLeaderboard,
} from '../../services/leveling/leveling.js';
import { getCachedUserRank } from '../../services/leveling/leaderboardCache.js';
import { generateRankCardAttachment } from '../../utils/levelingCard.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { rankBundleStore } from '../../utils/rankBundleStore.js';

const EMERALD_COLOR = '#2ECC71';

function buildProfileUrl(guildId, userId) {
  const base = (process.env.RANK_PROFILE_BASE_URL || process.env.LEVEL_PROFILE_URL || '').trim();
  if (!base) return null;
  return `${base.replace(/\/+$/, '')}/users/${encodeURIComponent(userId)}?guild=${encodeURIComponent(guildId)}`;
}

function buildRows({ customId, userId, isTextMode, disabled = false }) {
  const buttons = [
    new ButtonBuilder()
      .setCustomId(customId)
      .setLabel(isTextMode ? 'Card mode' : 'Text mode')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
  ];

  const profileUrl = buildProfileUrl(customId.split(':')[1] || '', userId);
  if (profileUrl) {
    buttons.push(
      new ButtonBuilder()
        .setLabel('Profile')
        .setStyle(ButtonStyle.Link)
        .setURL(profileUrl)
    );
  }

  return [new ActionRowBuilder().addComponents(buttons)];
}

function createProgressBar(percentage, length = 16) {
  const clamped = Math.max(0, Math.min(100, Number(percentage) || 0));
  const filled = Math.round((clamped / 100) * length);
  return '■'.repeat(filled) + '□'.repeat(length - filled);
}

function buildTextEmbed({ member, targetUser, stats, rank, xpNeeded, progress }) {
  const remaining = Math.max(0, xpNeeded - stats.xp);
  const lines = [
    `**Level ${stats.level}** · Rank **${rank > 0 ? `#${rank}` : 'Unranked'}** · Prestige **${stats.prestige}**`,
    `${createProgressBar(progress, 16)} **${progress}%** (${stats.xp.toLocaleString()} / ${xpNeeded.toLocaleString()} XP)`,
    `${remaining.toLocaleString()} XP to Level ${stats.level + 1}`,
    `Lifetime XP: **${stats.totalXp.toLocaleString()}** · Current XP: **${stats.xp.toLocaleString()}**`,
  ];
  if (typeof stats.messagesCount === 'number') {
    lines.push(`XP-earning messages: **${stats.messagesCount.toLocaleString()}**`);
  }

  return new EmbedBuilder()
    .setColor(EMERALD_COLOR)
    .setAuthor({
      name: `${member.displayName} (@${targetUser.username})`,
      iconURL: targetUser.displayAvatarURL({ forceStatic: true }),
    })
    .setDescription(lines.join('\n'));
}

export default {
  data: new SlashCommandBuilder()
    .setName('rank')
    .setDescription("Check your or another member's rank and level")
    .addUserOption((o) => o.setName('user').setDescription('The user to check').setRequired(false))
    .setDMPermission(false),
  category: 'Leveling',

  async execute(interaction, config, client) {
    try {
      await InteractionHelper.safeDefer(interaction);

      const levelingConfig = await getLevelingConfig(client, interaction.guildId);
      if (!levelingConfig?.enabled) {
        await InteractionHelper.safeEditReply(interaction, {
          embeds: [new EmbedBuilder().setColor('#f1c40f').setTitle('Leveling Disabled').setDescription('Leveling is disabled here.')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const targetUser = interaction.options.getUser('user') || interaction.user;
      const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      if (!member) {
        throw new TitanBotError('Member missing', ErrorTypes.USER_INPUT, 'Could not find that member in this server.');
      }

      const userData = await getUserLevelData(client, interaction.guildId, targetUser.id);
      const rawMsgs = userData?.messages ?? userData?.messageCount ?? userData?.xpMessages ?? null;
      const stats = {
        level: Number(userData?.level ?? 0),
        xp: Number(userData?.xp ?? 0),
        totalXp: Number(userData?.totalXp ?? userData?.lifetimeXp ?? userData?.xp ?? 0),
        prestige: Number(userData?.prestige ?? 0),
        messagesCount: typeof rawMsgs === 'number' && Number.isFinite(rawMsgs) ? rawMsgs : null,
      };

      const xpNeeded = Math.max(1, getXpForLevel(stats.level + 1) || 100);
      const progress = Math.max(0, Math.min(100, Math.floor((stats.xp / xpNeeded) * 100)));

      let rank = Number(userData?.rank) || 0;
      if (!rank) rank = await getCachedUserRank(client, interaction.guildId, targetUser.id).catch(() => 0);
      if (!rank) {
        const lb = await getLeaderboard(client, interaction.guildId, 500).catch(() => []);
        const sorted = [...lb].sort((a, b) => (b?.totalXp ?? b?.xp ?? 0) - (a?.totalXp ?? a?.xp ?? 0));
        const idx = sorted.findIndex((e) => String(e.userId) === String(targetUser.id));
        if (idx !== -1) rank = idx + 1;
      }

      // Eagerly build BOTH views together before sending
      const textEmbed = buildTextEmbed({ member, targetUser, stats, rank, xpNeeded, progress });
      const cardAttachment = await generateRankCardAttachment({
        user: targetUser,
        displayName: member.displayName,
        level: stats.level,
        xp: stats.xp,
        xpNeeded,
        totalXp: stats.totalXp,
        rank: rank > 0 ? rank : null,
        prestige: stats.prestige,
        messagesCount: stats.messagesCount,
      });

      const cardBuffer = cardAttachment?.attachment ? Buffer.from(cardAttachment.attachment) : null;
      const fileName = cardAttachment?.name || 'rank-card.png';
      const cardEmbed = new EmbedBuilder()
        .setColor(EMERALD_COLOR)
        .setTitle(`${member.displayName}'s Rank Card`)
        .setImage(`attachment://${fileName}`);

      const customId = `rank_toggle:${interaction.guildId}:${interaction.id}`;
      let isTextMode = !cardBuffer;

      const bundleKey = `${interaction.guildId}:${interaction.id}`;
      rankBundleStore.set(bundleKey, { cardBuffer, fileName, cardEmbed, textEmbed });

      const buildPayload = (textMode, disabled = false) => {
        const bundle = rankBundleStore.get(bundleKey);
        const rows = buildRows({ customId, userId: targetUser.id, isTextMode: textMode, disabled });
        if (textMode || !bundle?.cardBuffer) {
          return {
            embeds: [textEmbed],
            files: [],
            attachments: [],
            components: rows,
          };
        }
        return {
          embeds: [cardEmbed],
          files: [new AttachmentBuilder(Buffer.from(bundle.cardBuffer), { name: fileName })],
          components: rows,
        };
      };

      const msg = await InteractionHelper.safeEditReply(interaction, buildPayload(isTextMode));
      if (!msg?.createMessageComponentCollector) return;

      const collector = msg.createMessageComponentCollector({
        componentType: ComponentType.Button,
        filter: (i) => i.customId === customId,
        time: 180_000,
      });

      collector.on('collect', async (btn) => {
        if (btn.user.id !== interaction.user.id) {
          await btn.reply({ content: 'Only the command user can toggle this view.', flags: MessageFlags.Ephemeral });
          return;
        }
        isTextMode = !isTextMode;
        await btn.update(buildPayload(isTextMode));
      });

      collector.on('end', async () => {
        rankBundleStore.delete(bundleKey);
        await msg.edit({ components: buildRows({ customId, userId: targetUser.id, isTextMode, disabled: true }) }).catch(() => {});
      });
    } catch (error) {
      logger.error('Error executing /rank:', error);
      await InteractionHelper.safeEditReply(interaction, {
        embeds: [new EmbedBuilder().setColor('#e74c3c').setTitle('Rank Error').setDescription('Could not load rank card.')],
        flags: MessageFlags.Ephemeral,
      });
    }
  },
};
