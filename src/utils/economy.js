import { getEconomyKey as getEconomyStorageKey } from './database.js';
import { BotConfig } from '../config/bot.js';
import { normalizeEconomyData } from './schemas.js';
import { validateDiscordId, validateNumber } from './validation.js';
import { DEFAULT_ECONOMY_DATA } from './constants.js';
import { createError, ErrorTypes, wrapServiceBoundary } from './errorHandler.js';
import { getOrCreateEconomyAccount } from '../services/economyAccountService.js';
import {
    getEconomyMetadata,
    setEconomyMetadata,
    mutateEconomyMetadata,
} from '../services/economyMetadataService.js';
import { changeBalance } from '../services/economyTransactionService.js';
import { getInventory } from '../services/economyInventoryService.js';

const ECONOMY_CONFIG = BotConfig.economy || {};
const CURRENCY_CONFIG = ECONOMY_CONFIG.currency || {};
const BASE_BANK_CAPACITY = Number(ECONOMY_CONFIG.baseBankCapacity) || 1000000000;
const BANK_CAPACITY_PER_LEVEL = Number(ECONOMY_CONFIG.bankCapacityPerLevel) || 5000;
const COOLDOWNS = ECONOMY_CONFIG.cooldowns || {
    daily: 24 * 60 * 60 * 1000,
    work: 30 * 60 * 1000,
    fish: 45 * 60 * 1000,
    mine: 60 * 60 * 1000,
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
    standard: { id: 'standard', label: 'Standard Shift', payMultiplier: 1.0, shiftCredit: 1 },
    night: { id: 'night', label: 'Night Shift', payMultiplier: 1.25, shiftCredit: 1 },
    rush: { id: 'rush', label: 'Rush Shift', payMultiplier: 1.4, shiftCredit: 2 },
};

export function getJobTierConfig(tierNumber = 1) {
    const clamped = Math.max(1, Math.min(JOB_TIERS.length, Number(tierNumber) || 1));
    return JOB_TIERS.find((job) => job.tier === clamped) || JOB_TIERS[0];
}

export function getShiftTypeConfig(shiftKey) {
    const key = String(shiftKey || '').toLowerCase();
    if (SHIFT_TYPES[key]) return SHIFT_TYPES[key];
    const hour = new Date().getHours();
    return hour >= 22 || hour < 6 ? SHIFT_TYPES.night : SHIFT_TYPES.standard;
}

export function getEconomyKey(guildId, userId) {
    const validGuildId = validateDiscordId(guildId, 'guildId');
    const validUserId = validateDiscordId(userId, 'userId');
    if (!validGuildId || !validUserId) throw new Error('Invalid guild ID or user ID');
    return getEconomyStorageKey(validGuildId, validUserId);
}

export function getMaxBankCapacity(userData) {
    if (!userData) return BASE_BANK_CAPACITY;
    const bankLevel = Number(userData.bankLevel) || 0;
    let capacity = BASE_BANK_CAPACITY + (bankLevel * BANK_CAPACITY_PER_LEVEL);
    const upgrades = userData.upgrades || {};
    const inventory = userData.inventory || {};
    if (upgrades.bank_upgrade_1) capacity = Math.floor(capacity * 1.5);
    capacity += (Number(inventory.bank_note) || 0) * 10000;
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
    return `${symbol ? `${symbol} ` : ''}${safeAmount.toLocaleString()} ${unitLabel}`;
}

/**
 * Reads non-balance economy metadata plus the authoritative PostgreSQL account.
 * Database errors are intentionally allowed to propagate; a database outage
 * must never look like a fresh zero-balance member.
 */
export async function getEconomyData(client, guildId, userId) {
    const account = await getOrCreateEconomyAccount(client, guildId, userId);
    const [storedMetadata, inventory] = await Promise.all([
        getEconomyMetadata(client, guildId, userId),
        getInventory(client, guildId, userId),
    ]);
    const defaults = {
        ...DEFAULT_ECONOMY_DATA,
        wallet: Number(ECONOMY_CONFIG.startingBalance) || 0,
        jobTier: 1,
        jobRole: null,
        shiftsCompleted: 0,
        shiftDays: 0,
        lastShiftDayKey: null,
        lastWork: 0,
        lastFish: 0,
        lastMine: 0,
        dailyStreak: 0,
        lastDaily: 0,
        inventory: {},
        upgrades: {},
        cooldowns: {},
    };
    const normalized = normalizeEconomyData(storedMetadata, defaults);
    return {
        ...defaults,
        ...normalized,
        wallet: account.pouchBalance,
        bank: account.bankBalance,
        inventory,
        pouchBalance: account.pouchBalance,
        bankBalance: account.bankBalance,
    };
}

/** Compatibility writer for metadata only. wallet/bank fields are ignored. */
export async function setEconomyData(client, guildId, userId, data) {
    return setEconomyMetadata(client, guildId, userId, data);
}

export async function updateBalance(client, guildId, userId, options = {}) {
    if (options.wallet !== undefined && options.wallet !== 0) {
        const delta = Number(options.wallet);
        if (!Number.isSafeInteger(delta)) {
            throw createError('Invalid balance delta', ErrorTypes.VALIDATION, 'Crystal changes must be whole numbers.');
        }
        await changeBalance(client, {
            guildId,
            userId,
            amount: Math.abs(delta),
            balanceType: 'pouch',
            direction: delta > 0 ? 'add' : 'remove',
            transactionType: delta > 0 ? 'balance_add' : 'balance_remove',
            description: 'Economy balance utility update',
        });
    }

    if (options.bank !== undefined && options.bank !== 0) {
        const delta = Number(options.bank);
        if (!Number.isSafeInteger(delta)) {
            throw createError('Invalid bank delta', ErrorTypes.VALIDATION, 'Bank changes must be whole numbers.');
        }
        let maxBank = null;
        if (delta > 0) {
            maxBank = getMaxBankCapacity(await getEconomyData(client, guildId, userId));
        }
        await changeBalance(client, {
            guildId,
            userId,
            amount: Math.abs(delta),
            balanceType: 'bank',
            direction: delta > 0 ? 'add' : 'remove',
            transactionType: delta > 0 ? 'bank_add' : 'bank_remove',
            description: 'Economy bank utility update',
            maxBalance: maxBank,
        });
    }

    if (options.xp !== undefined) {
        const xpDelta = Number(options.xp);
        if (!Number.isSafeInteger(xpDelta)) {
            throw createError('Invalid economy XP delta', ErrorTypes.VALIDATION, 'Economy XP changes must be whole numbers.');
        }
        await mutateEconomyMetadata(client, guildId, userId, (current) => {
            const data = { ...current, xp: Math.max(0, (Number(current.xp) || 0) + xpDelta) };
            const xpNeeded = Math.floor(5 * Math.pow(data.level || 1, 2) + 50 * (data.level || 1) + 100);
            if (data.xp >= xpNeeded) {
                data.xp -= xpNeeded;
                data.level = (data.level || 1) + 1;
                data.leveledUp = true;
            }
            return data;
        });
    }

    return getEconomyData(client, guildId, userId);
}

export function checkCooldown(userData, action) {
    const cooldownTime = COOLDOWNS[action] || 0;
    const lastUsed = userData[`last${action.charAt(0).toUpperCase()}${action.slice(1)}`] || 0;
    const remaining = Math.max(0, (lastUsed + cooldownTime) - Date.now());
    return {
        onCooldown: remaining > 0,
        remaining,
        formatted: formatCooldown(remaining),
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

export function formatShopItem(item, index) {
    const prefix = item.emoji ? `${item.emoji} ` : '';
    return `**${index + 1}.** ${prefix}**${item.name}** — ${formatCurrency(item.price)}\n${item.description}\n`;
}

function validateMoneyAmount(amount) {
    const value = validateNumber(amount, 'amount');
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw createError('Invalid amount', ErrorTypes.VALIDATION, 'Amount must be a positive whole number.');
    }
    return value;
}

export const addMoney = wrapServiceBoundary(async function addMoney(
    client,
    guildId,
    userId,
    amount,
    type = 'wallet',
    idempotencyKey = null
) {
    const validAmount = validateMoneyAmount(amount);
    if (!['wallet', 'pouch', 'bank'].includes(type)) {
        throw createError('Invalid money type', ErrorTypes.VALIDATION, 'Type must be "wallet", "pouch" or "bank".');
    }
    const balanceType = type === 'bank' ? 'bank' : 'pouch';
    let maxBank = null;
    if (balanceType === 'bank') maxBank = getMaxBankCapacity(await getEconomyData(client, guildId, userId));
    const result = await changeBalance(client, {
        guildId,
        userId,
        amount: validAmount,
        balanceType,
        direction: 'add',
        transactionType: 'admin_add',
        description: 'Administrator economy adjustment',
        idempotencyKey,
        maxBalance: maxBank,
    });
    const newBalance = balanceType === 'bank'
        ? result.balances.bankBalance
        : result.balances.pouchBalance;
    return { newBalance, ...(balanceType === 'bank' ? { maxBank } : {}) };
}, {
    service: 'economy',
    operation: 'addMoney',
    userMessage: 'Failed to add Crystals. Please try again.',
});

export const removeMoney = wrapServiceBoundary(async function removeMoney(
    client,
    guildId,
    userId,
    amount,
    type = 'wallet',
    idempotencyKey = null
) {
    const validAmount = validateMoneyAmount(amount);
    if (!['wallet', 'pouch', 'bank'].includes(type)) {
        throw createError('Invalid money type', ErrorTypes.VALIDATION, 'Type must be "wallet", "pouch" or "bank".');
    }
    const balanceType = type === 'bank' ? 'bank' : 'pouch';
    const result = await changeBalance(client, {
        guildId,
        userId,
        amount: validAmount,
        balanceType,
        direction: 'remove',
        transactionType: 'admin_remove',
        description: 'Administrator economy adjustment',
        idempotencyKey,
    });
    const newBalance = balanceType === 'bank'
        ? result.balances.bankBalance
        : result.balances.pouchBalance;
    return { newBalance };
}, {
    service: 'economy',
    operation: 'removeMoney',
    userMessage: 'Failed to remove Crystals. Please try again.',
});
