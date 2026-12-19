import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { getSnipes } from '../../services/snipeCache.js';

const MAX_POSITION = 5;

function ago(ms) {
  return `<t:${Math.floor(ms / 1000)}:R>`;
}

export default {
  data: new SlashCommandBuilder()
    .setName('snipe')
    .setDescription('Show the last deleted or edited message in this channel')
    .addStringOption((option) =>
      option
        .setName('type')
        .setDescription('What to show (default: deleted)')
        .setRequired(false)
        .addChoices(
          { name: 'Deleted message', value: 'deleted' },
          { name: 'Edited message', value: 'edited' }
        )
    )
    .addIntegerOption((option) =>
      option
        .setName('position')
        .setDescription('1 = most recent, up to 5 (default: 1)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(MAX_POSITION)
    )
    .setDMPermission(false),
  category: 'Utility',

  async execute(interaction) {
    const type = interaction.options.getString('type') || 'deleted';
    const position = interaction.options.getInteger('position') || 1;

    const snipes = getSnipes(interaction.channelId, type);
    const entry = snipes[position - 1];

    if (!entry) {
      const none = type === 'edited' ? 'edited' : 'deleted';
      await InteractionHelper.safeReply(interaction, {
        embeds: [
          createEmbed({
            title: 'Nothing to snipe',
            description:
              snipes.length > 0
                ? `Only **${snipes.length}** recent ${none} message${snipes.length === 1 ? '' : 's'} saved in this channel.`
                : `No ${none} messages saved in this channel. Messages are remembered for 1 hour and only if they were sent while the bot was online.`,
          }),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const footer = `${type === 'edited' ? 'Edited' : 'Deleted'} message ${position}/${snipes.length}`;
    const author = { name: entry.authorName, ...(entry.authorAvatar ? { iconURL: entry.authorAvatar } : {}) };

    let embed;
    if (type === 'edited') {
      embed = createEmbed({
        author,
        footer,
        fields: [
          { name: 'Before', value: entry.before },
          { name: 'After', value: entry.after },
          { name: 'Edited', value: `${ago(entry.at)} • [Jump to message](${entry.url})` },
        ],
      });
    } else {
      const files = entry.attachments.map((a) => `[${a.name}](${a.url})`).join('\n');
      embed = createEmbed({
        author,
        footer,
        description: entry.content || '*(no text)*',
        fields: [
          ...(files ? [{ name: 'Attachments', value: files.slice(0, 1024) }] : []),
          { name: 'Deleted', value: `${ago(entry.at)} (sent ${ago(entry.sentAt)})` },
        ],
      });
      const image = entry.attachments.find((a) => a.isImage);
      if (image) embed.setImage(image.url);
    }

    await InteractionHelper.safeReply(interaction, {
      embeds: [embed],
      allowedMentions: { parse: [] },
    });
  },
};
