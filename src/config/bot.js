
import { logger } from '../utils/logger.js';

export const botConfig = {
  presence: {
    status: 'online',
    activities: [
      {
        name: 'Lounge Staff',
        state: 'Tending the Lounge • Utilities & Crystals',
        type: 4,
      },
    ],
  },

  commands: {
    owners: process.env.OWNER_IDS
      ?.split(',')
      .map((id) => id.trim())
      .filter(Boolean) || [],
    defaultCooldown: 2,
    deleteCommands: false,
    testGuildId: process.env.TEST_GUILD_ID,
    maintenanceMode: process.env.MAINTENANCE_MODE === 'true',
    prefix: process.env.PREFIX || '!',
  },

  applications: {
    defaultQuestions: [
      {
        question: 'What name or alias do you go by in the lounge?',
        required: true,
      },
      {
        question: 'What is your age or general bracket?',
        required: true,
      },
      {
        question: 'What brings you to the lounge and how would you like to contribute?',
        required: true,
      },
    ],
    statusColors: {
      pending: '#9B59B6',
      approved: '#57F287',
      denied: '#ED4245',
    },
    applicationCooldown: 8,
    deleteDeniedAfter: 7,
    deleteApprovedAfter: 30,
    managerRoles: [],
  },

  embeds: {
    colors: {
      primary: '#6B3FA0',
      secondary: '#1E1B2E',
      success: '#57F287',
      error: '#ED4245',
      warning: '#FEE75C',
      info: '#8E63CE',
      light: '#FFFFFF',
      dark: '#1E1B2E',
      gray: '#99AAB5',
      blurple: '#6B3FA0',
      green: '#57F287',
      yellow: '#FEE75C',
      fuchsia: '#B57EDC',
      red: '#ED4245',
      black: '#000000',
      economy: '#B57EDC',
      priority: {
        none: '#95A5A6',
        low: '#8E63CE',
        medium: '#2ECC71',
        high: '#FEE75C',
        urgent: '#ED4245',
      },
    },
    footer: {
      text: 'Lounge Staff • Celestial Lounge',
      icon: null,
    },
    thumbnail: null,
    author: {
      name: null,
      icon: null,
      url: null,
    },
  },

  economy: {
    currency: {
      name: 'crystal',
      namePlural: 'crystals',
      symbol: '◈',
    },
    startingBalance: 0,
    baseBankCapacity: 1000000000,
    dailyAmount: 1500,
    workMin: 500,
    workMax: 1500,
    begMin: 10,
    begMax: 500,
    cooldowns: {
      daily: 24 * 60 * 60 * 1000,
      work: 30 * 60 * 1000,
      heist: 60 * 60 * 1000,
    },
    robSuccessRate: 0.35,
    robFailJailTime: 7200000,
  },

  shop: {},

  messages: {
    noPermission: 'You do not have permission to run this command.',
    cooldownActive: 'Give it {time} before using that command again.',
    errorOccurred: 'Something went wrong while running that command.',
    missingPermissions: 'I am missing the permissions needed to complete that action.',
    commandDisabled: 'That command is currently disabled.',
    maintenanceMode: 'Lounge Staff is currently in maintenance mode.',
  },

  features: {
    economy: true,
    leveling: true,
    utility: true,
    applications: true,
  },
};

export function validateConfig(config) {
  const errors = [];

  if (process.env.NODE_ENV !== 'production') {
    logger.debug('Environment variables check:');
    logger.debug('DISCORD_TOKEN exists:', !!process.env.DISCORD_TOKEN);
    logger.debug('TOKEN exists:', !!process.env.TOKEN);
    logger.debug('CLIENT_ID exists:', !!process.env.CLIENT_ID);
    logger.debug('NODE_ENV:', process.env.NODE_ENV);
    logger.debug('DATABASE_URL exists:', !!process.env.DATABASE_URL);
  }

  if (!process.env.DISCORD_TOKEN && !process.env.TOKEN) {
    errors.push(
      'Bot token is required (DISCORD_TOKEN or TOKEN environment variable)',
    );
  }

  if (!process.env.CLIENT_ID) {
    errors.push('Client ID is required (CLIENT_ID environment variable)');
  }

  if (process.env.NODE_ENV === 'production') {
    const hasConnectionUrl = Boolean(
      process.env.POSTGRES_URL || process.env.DATABASE_URL,
    );

    if (!hasConnectionUrl) {
      if (!process.env.POSTGRES_HOST) {
        errors.push(
          'PostgreSQL connection is required in production (set DATABASE_URL/POSTGRES_URL, or POSTGRES_HOST)',
        );
      }

      if (!process.env.POSTGRES_USER) {
        errors.push(
          'PostgreSQL user is required in production (set DATABASE_URL/POSTGRES_URL, or POSTGRES_USER)',
        );
      }

      if (!process.env.POSTGRES_PASSWORD) {
        errors.push(
          'PostgreSQL password is required in production (set DATABASE_URL/POSTGRES_URL, or POSTGRES_PASSWORD)',
        );
      }
    }
  }

  return errors;
}

const configErrors = validateConfig(botConfig);

if (configErrors.length > 0) {
  logger.error('Bot configuration errors:', configErrors.join('\n'));

  if (process.env.NODE_ENV === 'production') {
    process.exit(1);
  }
}

export const BotConfig = botConfig;

function normalizeCategoryKey(category) {
  return String(category || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

export function getCommandPrefix() {
  return botConfig.commands?.prefix ?? '!';
}

export function getBotOwners() {
  return (botConfig.commands?.owners ?? [])
    .map((id) => String(id).trim())
    .filter(Boolean);
}

export function isBotOwner(userId) {
  if (!userId) return false;

  return getBotOwners().includes(String(userId));
}

export function isMaintenanceMode() {
  return botConfig.commands?.maintenanceMode === true;
}

export function getBotMessage(key, replacements = {}) {
  let message = botConfig.messages?.[key] || key;

  for (const [placeholder, value] of Object.entries(replacements)) {
    message = message.replace(
      new RegExp(`\\{${placeholder}\\}`, 'g'),
      String(value),
    );
  }

  return message;
}

export function isFeatureEnabled(featureKey) {
  if (!featureKey) return true;

  return botConfig.features?.[featureKey] !== false;
}

const COMMAND_CATEGORY_FEATURE_MAP = {
  economy: 'economy',
  leveling: 'leveling',
  utility: 'utility',
};

export function isCommandCategoryEnabled(category) {
  const normalized = normalizeCategoryKey(category);

  if (!normalized || normalized === 'core') {
    return true;
  }

  const featureKey = COMMAND_CATEGORY_FEATURE_MAP[normalized];

  if (!featureKey) {
    return true;
  }

  return isFeatureEnabled(featureKey);
}

export function getApplicationStatusColor(status) {
  const colors = botConfig.applications?.statusColors || {};
  const hex = colors[status];

  return hex
    ? getColor(hex)
    : getColor(
        status === 'approved'
          ? 'success'
          : status === 'denied'
            ? 'error'
            : 'warning',
      );
}

export function getDefaultApplicationQuestions() {
  return (botConfig.applications?.defaultQuestions || [])
    .map((entry) =>
      typeof entry === 'string' ? entry : entry.question,
    )
    .filter(Boolean);
}

export function getColor(path, fallback = '#99AAB5') {
  if (typeof path === 'number') return path;

  if (typeof path === 'string' && path.startsWith('#')) {
    return parseInt(path.replace('#', ''), 16);
  }

  const result = String(path || '')
    .split('.')
    .reduce(
      (obj, key) =>
        obj && obj[key] !== undefined ? obj[key] : fallback,
      botConfig.embeds.colors,
    );

  if (typeof result === 'string' && result.startsWith('#')) {
    return parseInt(result.replace('#', ''), 16);
  }

  return result;
}

export function getRandomColor() {
  const colors = Object.values(botConfig.embeds.colors).flatMap(
    (color) =>
      typeof color === 'string'
        ? color
        : Object.values(color).filter(
            (value) => typeof value === 'string',
          ),
  );

  return colors[Math.floor(Math.random() * colors.length)];
}

export default botConfig;
