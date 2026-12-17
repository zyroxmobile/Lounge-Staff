import { getEconomyKey as getEconomyStorageKey } from './database.js';
import { BotConfig } from '../config/bot.js';
import { normalizeEconomyData } from './schemas.js';
import { logger } from './logger.js';
import { validateDiscordId, validateNumber } from './validation.js';
import { DEFAULT_ECONOMY_DATA } from './constants.js';
import { createError, ErrorTypes, wrapServiceBoundary } from './errorHandler.js';

const ECONOMY_CONFIG = BotConfig.economy || {};
const CURRENCY_CONFIG = ECONOMY_CONFIG.currency || {};
const BASE_BANK_CAPACITY = ECONOMY_CONFIG.baseBankCapacity || 10000;
const BANK_CAPACITY_PER_LEVEL = ECONOMY_CONFIG.bankCapacityPerLevel || 5000;
const ROB_SUCCESS_RATE = typeof ECONOMY_CONFIG.robSuccessRate === 'number'
    ? ECONOMY_CONFIG.robSuccessRate
    : 0.4;
const COOLDOWNS = ECONOMY_CONFIG.cooldowns || {
    daily: 24 * 60 * 60 * 1000,
    work: 30 * 60 * 1000,
    crime: 2 * 60 * 60 * 1000,
    rob: 4 * 60 * 60 * 1000,
};

export const JOB_TIERS = [
    {
        tier: 1,
        title: 'Lounge Intern',
        minPay: 120,
        maxPay: 220,
        shiftsToPromote: 5,
        daysToPromote: 2,
        roles: ['Barista', 'Janitor', 'Cashier', 'Delivery Runner', 'Archive Helper'],
    },
    {
        tier: 2,
        title: 'Shift Specialist',
        minPay: 260,
        maxPay: 450,
        shiftsToPromote: 8,
        daysToPromote: 3,
        roles: ['Shift Coordinator', 'Bot Technician', 'Event Crew', 'Crystal Sorter'],
    },
    {
        tier: 3,
        title: 'Senior Operator',
        minPay: 500,
        maxPay: 850,
        shiftsToPromote: 12,
        daysToPromote: 4,
        roles: ['Systems Engineer', 'Vault Guardian', 'Host Lead', 'Data Analyst'],
    },
    {
        tier: 4,
        title: 'Lounge Director',
        minPay: 900,
        maxPay: 1500,
        shiftsToPromote: null,
        daysToPromote: null,
        roles: ['Executive Producer', 'Crystal Architect', 'Operations Director'],
    },
];

export const SHIFT_TYPES = {
    standard: {
        id: 'standard',
        label: 'Standard Shift',
        payMultiplier: 1.0,
        shiftCredit: 1,
    },
    night: {
        id: 'night',
        label: 'Night Shift',
        payMultiplier: 1.25,
        shiftCredit: 1,
    },
    rush: {
        id: 'rush',
        label: 'Rush Shift',
        payMultiplier: 1.4,
        shiftCredit: 2,
    },
};

export function getJobTierConfig(tierNumber = 1) {
    const clamped = Math.max(1, Math.min(JOB_TIERS.length, Number(tierNumber) || 1));
    return JOB_TIERS.find(j => j.tier === clamped) || JOB_TIERS[0];
}

export function getShiftTypeConfig(shiftKey) {
    const key = String(shiftKey || '').toLowerCase();
    if (SHIFT_TYPES[key]) return SHIFT_TYPES[key];
    const hour = new Date().getHours();
    if (hour >= 22 || hour < 6) return SHIFT_TYPES.night;
    return SHIFT_TYPES.standard;
}

export function getEconomyKey(guildId, userId) {
    const validGuildId = validateDiscordId(guildId, 'guildId');
    const validUserId = validateDiscordId(userId, 'userId');

    if (!validGuildId || !validUserId) {
        throw new Error('Invalid guild ID or user ID');
    }

    return getEconomyStorageKey(validGuildId, validUserId);
}

export function getMaxBankCapacity(userData) {
    if (!userData) return BASE_BANK_CAPACITY;

    const bankLevel = userData.bankLevel || 0;
    let capacity = BASE_BANK_CAPACITY + (bankLevel * BANK_CAPACITY_PER_LEVEL);

    const upgrades = userData.upgrades || {};
    const inventory = userData.inventory || {};

    if (upgrades['bank_upgrade_1']) {
        capacity = Math.floor(capacity * 1.5);
    }

    const bankNotes = inventory['bank_note'] || 0;
    capacity += (bankNotes * 10000);

    return capacity;
}

export function formatCrystalAmount(amount) {
    const safeAmount = Number(amount) || 0;
    const symbol = (CURRENCY_CONFIG.symbol || '◈').trim();
    return `${symbol} ${safeAmount.toLocaleString()}`.trim();
}

export function formatCurrency(amount) {
    const safeAmount = Number(amount) || 0;
    const singular = CURRENCY_CONFIG.name || 'crystal';
    const plural = CURRENCY_CONFIG.namePlural || `${singular}s`;
    const unitLabel = Math.abs(safeAmount) === 1 ? singular : plural;
    const symbol = (CURRENCY_CONFIG.symbol || '').trim();
    const prefix = symbol ? `${symbol} ` : '';

    return `${prefix}${safeAmount.toLocaleString()} ${unitLabel}`;
}

export async function getEconomyData(client, guildId, userId) {
    try {
        if (!client.db || typeof client.db.get !== 'function') {
            throw new Error('Database not available');
        }

        const key = getEconomyKey(guildId, userId);
        const data = await client.db.get(key, {});
        const defaults = {
            ...DEFAULT_ECONOMY_DATA,
            wallet: ECONOMY_CONFIG.startingBalance ?? DEFAULT_ECONOMY_DATA.wallet,
            jobTier: 1,
            jobRole: null,
            shiftsCompleted: 0,
            shiftDays: 0,
            lastShiftDayKey: null,
            lastWork: 0,
            dailyStreak: 0,
            lastDaily: 0,
        };

        return { ...defaults, ...normalizeEconomyData(data, defaults) };
    } catch (error) {
        logger.error(`Error getting economy data for user ${userId}`, error);
        return {
            ...DEFAULT_ECONOMY_DATA,
            ...normalizeEconomyData({}, DEFAULT_ECONOMY_DATA),
            jobTier: 1,
            jobRole: null,
            shiftsCompleted: 0,
            shiftDays: 0,
            lastShiftDayKey: null,
            lastWork: 0,
            dailyStreak: 0,
            lastDaily: 0,
        };
    }
}

export async function setEconomyData(client, guildId, userId, data) {
    try {
        if (!client.db || typeof client.db.set !== 'function') {
            throw new Error('Database not available');
        }

        const key = getEconomyKey(guildId, userId);
        const normalized = { ...data, ...normalizeEconomyData(data, DEFAULT_ECONOMY_DATA) };
        await client.db.set(key, normalized);
        return true;
    } catch (error) {
        logger.error(`Error saving economy data for user ${userId}`, error);
        return false;
    }
}

export async function updateBalance(client, guildId, userId, options = {}) {
    const data = await getEconomyData(client, guildId, userId);

    if (options.wallet !== undefined) {
        data.wallet = Math.max(0, (data.wallet || 0) + options.wallet);
    }

    if (options.bank !== undefined) {
        const maxBank = getMaxBankCapacity(data);
        data.bank = Math.min(Math.max(0, (data.bank || 0) + options.bank), maxBank);
    }

    if (options.xp !== undefined) {
        data.xp = Math.max(0, (data.xp || 0) + options.xp);

        const xpNeeded = Math.floor(5 * Math.pow(data.level || 1, 2) + 50 * (data.level || 1) + 100);
        if (data.xp >= xpNeeded) {
            data.xp -= xpNeeded;
            data.level = (data.level || 1) + 1;
            data.leveledUp = true;
        }
    }

    await setEconomyData(client, guildId, userId, data);
    return data;
}

export function checkCooldown(userData, action) {
    const cooldownTime = COOLDOWNS[action] || 0;
    const lastUsed = userData[`last${action.charAt(0).toUpperCase() + action.slice(1)}`] || 0;
    const now = Date.now();
    const remaining = Math.max(0, (lastUsed + cooldownTime) - now);

    return {
        onCooldown: remaining > 0,
        remaining,
        formatted: formatCooldown(remaining)
    };
}

function formatCooldown(ms) {
    if (ms < 1000) return 'now';

    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) return `${days}d ${hours % 24}h`;
    if (hours > 0) return `${hours}h ${minutes % 60}m`;
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
}

export function getCrimeOutcome() {
    const outcomes = [
        {
            success: true,
            amount: Math.floor(Math.random() * 450) + 150,
            message: 'You slipped past the guards and claimed {amount}!'
        },
        {
            success: true,
            amount: Math.floor(Math.random() * 300) + 100,
            message: 'You lifted a loose pouch of {amount} from the shadows!'
        },
        {
            success: true,
            amount: Math.floor(Math.random() * 600) + 200,
            message: 'You bypassed the vault lock and pocketed {amount}!'
        },
        {
            success: false,
            fine: Math.floor(Math.random() * 250) + 100,
            message: 'You were caught red-handed and paid a fine of {fine}!'
        },
        {
            success: false,
            fine: Math.floor(Math.random() * 300) + 120,
            message: 'Lounge security intercepted you! You paid {fine} to settle things.'
        },
        {
            success: false,
            fine: 0,
            message: 'Your attempt failed, but you slipped away unnoticed!'
        }
    ];

    return outcomes[Math.floor(Math.random() * outcomes.length)];
}

export function getRobOutcome(targetBalance) {
    if (targetBalance <= 0) {
        return {
            success: false,
            amount: 0,
            message: 'The target has no crystals to steal!'
        };
    }

    const success = Math.random() < ROB_SUCCESS_RATE;

    if (success) {
        const amount = Math.min(
            Math.floor(Math.random() * (targetBalance * 0.3)) + 1,
            targetBalance
        );

        return {
            success: true,
            amount,
            message: `You successfully pilfered {amount} from them!`
        };
    }

    const fine = Math.floor(Math.random() * 350) + 150;
    return {
        success: false,
        amount: 0,
        fine,
        message: `You got caught! You had to pay a fine of {fine}.`
    };
}

export function formatShopItem(item, index) {
    const prefix = item.emoji ? `${item.emoji} ` : '';
    return `**${index + 1}.** ${prefix}**${item.name}** — ${formatCurrency(item.price)}\n${item.description}\n`;
}

export const addMoney = wrapServiceBoundary(async function addMoney(client, guildId, userId, amount, type = 'wallet') {
    const validAmount = validateNumber(amount, 'amount');
    if (validAmount === null || validAmount <= 0) {
        throw createError(
            'Invalid amount',
            ErrorTypes.VALIDATION,
            'Amount must be a positive number.',
            { guildId, userId, amount, operation: 'addMoney' }
        );
    }

    if (type !== 'wallet' && type !== 'bank') {
        throw createError(
            'Invalid money type',
            ErrorTypes.VALIDATION,
            'Type must be "wallet" or "bank".',
            { guildId, userId, type, operation: 'addMoney' }
        );
    }

    const userData = await getEconomyData(client, guildId, userId);

    if (type === 'bank') {
        const maxBank = getMaxBankCapacity(userData);
        if ((userData.bank || 0) + validAmount > maxBank) {
            throw createError(
                'Bank capacity exceeded',
                ErrorTypes.VALIDATION,
                `Bank capacity exceeded. Current: ${formatCurrency(userData.bank || 0)}, Max: ${formatCurrency(maxBank)}.`,
                { guildId, userId, current: userData.bank || 0, max: maxBank, operation: 'addMoney' }
            );
        }
        userData.bank = (userData.bank || 0) + validAmount;
    } else {
        userData.wallet = (userData.wallet || 0) + validAmount;
    }

    await setEconomyData(client, guildId, userId, userData);

    return {
        newBalance: type === 'bank' ? userData.bank : userData.wallet,
        ...(type === 'bank' ? { maxBank: getMaxBankCapacity(userData) } : {}),
    };
}, {
    service: 'economy',
    operation: 'addMoney',
    userMessage: 'Failed to add crystals. Please try again.',
});

export const removeMoney = wrapServiceBoundary(async function removeMoney(client, guildId, userId, amount, type = 'wallet') {
    const validAmount = validateNumber(amount, 'amount');
    if (validAmount === null || validAmount <= 0) {
        throw createError(
            'Invalid amount',
            ErrorTypes.VALIDATION,
            'Amount must be a positive number.',
            { guildId, userId, amount, operation: 'removeMoney' }
        );
    }

    if (type !== 'wallet' && type !== 'bank') {
        throw createError(
            'Invalid money type',
            ErrorTypes.VALIDATION,
            'Type must be "wallet" or "bank".',
            { guildId, userId, type, operation: 'removeMoney' }
        );
    }

    const userData = await getEconomyData(client, guildId, userId);

    if (type === 'bank') {
        if ((userData.bank || 0) < validAmount) {
            throw createError(
                'Insufficient bank funds',
                ErrorTypes.VALIDATION,
                `Insufficient crystals in bank. You have ${formatCurrency(userData.bank || 0)}, need ${formatCurrency(validAmount)}.`,
                { guildId, userId, current: userData.bank || 0, required: validAmount, operation: 'removeMoney' }
            );
        }
        userData.bank = (userData.bank || 0) - validAmount;
    } else {
        if ((userData.wallet || 0) < validAmount) {
            throw createError(
                'Insufficient wallet funds',
                ErrorTypes.VALIDATION,
                `Insufficient crystals in wallet. You have ${formatCurrency(userData.wallet || 0)}, need ${formatCurrency(validAmount)}.`,
                { guildId, userId, current: userData.wallet || 0, required: validAmount, operation: 'removeMoney' }
            );
        }
        userData.wallet = (userData.wallet || 0) - validAmount;
    }

    await setEconomyData(client, guildId, userId, userData);

    return {
        newBalance: type === 'bank' ? userData.bank : userData.wallet,
    };
}, {
    service: 'economy',
    operation: 'removeMoney',
    userMessage: 'Failed to remove crystals. Please try again.',
});
