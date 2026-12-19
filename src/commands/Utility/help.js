import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const EMERALD_COLOR = '#2ECC71';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMMANDS_ROOT = path.resolve(__dirname, '..');

const CATEGORY_CHOICES = [
  { name: 'Birthday', value: 'birthday' },
  { name: 'Economy', value: 'economy' },
  { name: 'Fun', value: 'fun' },
  { name: 'Join to Create', value: 'jointocreate' },
  { name: 'Leveling', value: 'leveling' },
  { name: 'Logging', value: 'logging' },
  { name: 'Moderation', value: 'moderation' },
  { name: 'Music', value: 'music' },
  { name: 'Search', value: 'search' },
  { name: 'Server Stats', value: 'serverstats' },
  { name: 'Ticket', value: 'ticket' },
  { name: 'Tools', value: 'tools' },
  { name: 'Utility', value: 'utility' },
  { name: 'Verification', value: 'verification' },
  { name: 'Welcome', value: 'welcome' },
];

const FOLDER_TO_CATEGORY = {
  birthday: 'Birthday',
  economy: 'Economy',
  fun: 'Fun',
  jointocreate: 'Join to Create',
  leveling: 'Leveling',
  logging: 'Logging',
  moderation: 'Moderation',
  music: 'Music',
  search: 'Search',
  serverstats: 'Server Stats',
  ticket: 'Ticket',
  tools: 'Tools',
  utility: 'Utility',
  verification: 'Verification',
  welcome: 'Welcome',
};

function getAccessLabel(cmdData) {
  const perms = cmdData?.default_member_permissions;
  if (!perms) return 'Everyone';

  const bitfield = BigInt(perms);
  if ((bitfield & PermissionFlagsBits.Administrator) === PermissionFlagsBits.Administrator) {
    return 'Admin exclusive';
  }
  if (
    (bitfield & PermissionFlagsBits.BanMembers) === PermissionFlagsBits.BanMembers ||
    (bitfield & PermissionFlagsBits.KickMembers) === PermissionFlagsBits.KickMembers ||
    (bitfield & PermissionFlagsBits.ModerateMembers) === PermissionFlagsBits.ModerateMembers
  ) {
    return 'Moderator exclusive';
  }
  if ((bitfield & PermissionFlagsBits.ManageGuild) === PermissionFlagsBits.ManageGuild) {
    return 'Staff exclusive';
  }
  return 'Staff exclusive';
}

async function loadCommandsByCategory(client) {
  const grouped = new Map();
  for (const label of Object.values(FOLDER_TO_CATEGORY)) {
    grouped.set(label, []);
  }

  const pushCommand = (folderKey, cmd) => {
    const json = cmd?.data?.toJSON?.() ?? cmd?.data;
    if (!json?.name) return;
    const label = FOLDER_TO_CATEGORY[folderKey] || cmd.category || 'Utility';
    if (!grouped.has(label)) grouped.set(label, []);
    const list = grouped.get(label);
    if (list.some((item) => item.name === json.name)) return;

    const access = cmd.accessLabel || getAccessLabel(json);
    list.push({
      name: json.name,
      description: json.description || 'No description.',
      access,
    });
  };

  if (client?.commands?.size) {
    for (const cmd of client.commands.values()) {
      const folderKey = String(cmd.category || 'utility').toLowerCase().replace(/\s+/g, '');
      pushCommand(folderKey, cmd);
    }
    return grouped;
  }

  const entries = fs.readdirSync(COMMANDS_ROOT, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const folderPath = path.join(COMMANDS_ROOT, entry.name);
    const files = fs.readdirSync(folderPath).filter((f) => f.endsWith('.js'));
    for (const file of files) {
      const mod = await import(pathToFileURL(path.join(folderPath, file)).href);
      const cmd = mod.default;
      if (cmd?.data) pushCommand(entry.name.toLowerCase(), cmd);
    }
  }

  return grouped;
}

export default {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Browse command categories or view commands in a category')
    .setDMPermission(false)
    .addStringOption((opt) =>
      opt
        .setName('category')
        .setDescription('Which category do you want help for?')
        .setRequired(false)
        .addChoices(...CATEGORY_CHOICES)
    ),
  category: 'Utility',

  async execute(interaction, _config, client) {
    const selected = interaction.options.getString('category');
    const grouped = await loadCommandsByCategory(client);

    if (!selected) {
      const lines = CATEGORY_CHOICES.map((c) => {
        const count = grouped.get(c.name)?.length ?? 0;
        return `**${c.name}** — ${count} command${count === 1 ? '' : 's'}`;
      });

      const embed = new EmbedBuilder()
        .setColor(EMERALD_COLOR)
        .setTitle('Lounge Staff — Help Categories')
        .setDescription(
          [
            'Run `/help category:` and pick a category from the list above the typing bar.',
            '',
            ...lines,
          ].join('\n')
        );

      return InteractionHelper.safeReply(interaction, { embeds: [embed] });
    }

    const label = FOLDER_TO_CATEGORY[selected] || selected;
    const commands = (grouped.get(label) || []).sort((a, b) => a.name.localeCompare(b.name));

    const body = commands.length
      ? commands
          .map((c) => `**/${c.name}** — ${c.description} *(${c.access})*`)
          .join('\n')
      : 'No commands found in this category yet.';

    const embed = new EmbedBuilder()
      .setColor(EMERALD_COLOR)
      .setTitle(`${label} Commands`)
      .setDescription(body);

    return InteractionHelper.safeReply(interaction, { embeds: [embed] });
  },
};
