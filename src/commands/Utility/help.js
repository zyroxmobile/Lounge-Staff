
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SlashCommandBuilder,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const EMERALD_COLOR = '#2ECC71';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMMANDS_ROOT = path.resolve(__dirname, '..');

const CATEGORY_CHOICES = [
  { name: 'Core', value: 'core' },
  { name: 'Economy', value: 'economy' },
  { name: 'Leveling', value: 'leveling' },
  { name: 'Utility', value: 'utility' },
];

const FOLDER_TO_CATEGORY = {
  core: 'Core',
  economy: 'Economy',
  leveling: 'Leveling',
  utility: 'Utility',
};

function getAccessLabel(cmdData) {
  const perms = cmdData?.default_member_permissions;

  if (!perms) return 'Everyone';

  const bitfield = BigInt(perms);

  if (
    (bitfield & PermissionFlagsBits.Administrator) ===
    PermissionFlagsBits.Administrator
  ) {
    return 'Admin exclusive';
  }

  if (
    (bitfield & PermissionFlagsBits.BanMembers) ===
      PermissionFlagsBits.BanMembers ||
    (bitfield & PermissionFlagsBits.KickMembers) ===
      PermissionFlagsBits.KickMembers ||
    (bitfield & PermissionFlagsBits.ModerateMembers) ===
      PermissionFlagsBits.ModerateMembers
  ) {
    return 'Moderator exclusive';
  }

  if (
    (bitfield & PermissionFlagsBits.ManageGuild) ===
    PermissionFlagsBits.ManageGuild
  ) {
    return 'Staff exclusive';
  }

  return 'Staff exclusive';
}

async function loadCommandsByCategory(client) {
  const grouped = new Map();

  for (const category of Object.values(FOLDER_TO_CATEGORY)) {
    grouped.set(category, []);
  }

  const pushCommand = (folderKey, cmd) => {
    const json = cmd?.data?.toJSON?.() ?? cmd?.data;

    if (!json?.name) return;

    const normalizedFolder = String(folderKey || 'utility')
      .toLowerCase()
      .replace(/\s+/g, '');

    const label =
      FOLDER_TO_CATEGORY[normalizedFolder] ||
      FOLDER_TO_CATEGORY[
        String(cmd.category || '')
          .toLowerCase()
          .replace(/\s+/g, '')
      ] ||
      'Utility';

    if (!grouped.has(label)) {
      grouped.set(label, []);
    }

    const list = grouped.get(label);

    if (list.some((item) => item.name === json.name)) {
      return;
    }

    list.push({
      name: json.name,
      description: json.description || 'No description.',
      access: cmd.accessLabel || getAccessLabel(json),
    });
  };

  if (client?.commands?.size) {
    for (const cmd of client.commands.values()) {
      const folderKey = String(cmd.category || 'utility')
        .toLowerCase()
        .replace(/\s+/g, '');

      pushCommand(folderKey, cmd);
    }

    return grouped;
  }

  const entries = fs.readdirSync(COMMANDS_ROOT, {
    withFileTypes: true,
  });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const folderKey = entry.name.toLowerCase();

    if (!FOLDER_TO_CATEGORY[folderKey]) continue;

    const folderPath = path.join(COMMANDS_ROOT, entry.name);

    const files = fs
      .readdirSync(folderPath)
      .filter((file) => file.endsWith('.js'));

    for (const file of files) {
      const filePath = path.join(folderPath, file);

      const mod = await import(
        pathToFileURL(filePath).href
      );

      const command = mod.default;

      if (command?.data) {
        pushCommand(folderKey, command);
      }
    }
  }

  return grouped;
}

export default {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription(
      'Browse command categories or view commands in a category',
    )
    .setDMPermission(false)
    .addStringOption((option) =>
      option
        .setName('category')
        .setDescription('Which category do you want help for?')
        .setRequired(false)
        .addChoices(...CATEGORY_CHOICES),
    ),

  category: 'Utility',

  async execute(interaction, _config, client) {
    const selected = interaction.options.getString('category');

    const grouped = await loadCommandsByCategory(client);

    if (!selected) {
      const lines = CATEGORY_CHOICES.map((category) => {
        const count =
          grouped.get(category.name)?.length ?? 0;

        return `**${category.name}** — ${count} command${
          count === 1 ? '' : 's'
        }`;
      });

      const embed = new EmbedBuilder()
        .setColor(EMERALD_COLOR)
        .setTitle('Lounge Staff — Help Categories')
        .setDescription(
          [
            'Run `/help category:` and select a category from the list.',
            '',
            ...lines,
          ].join('\n'),
        );

      return InteractionHelper.safeReply(interaction, {
        embeds: [embed],
      });
    }

    const label =
      FOLDER_TO_CATEGORY[selected] || selected;

    const commands = (
      grouped.get(label) || []
    ).sort((a, b) => a.name.localeCompare(b.name));

    const body = commands.length
      ? commands
          .map(
            (command) =>
              `**/${command.name}** — ${command.description} *(${command.access})*`,
          )
          .join('\n')
      : 'No commands found in this category yet.';

    const embed = new EmbedBuilder()
      .setColor(EMERALD_COLOR)
      .setTitle(`${label} Commands`)
      .setDescription(body);

    return InteractionHelper.safeReply(interaction, {
      embeds: [embed],
    });
  },
};
