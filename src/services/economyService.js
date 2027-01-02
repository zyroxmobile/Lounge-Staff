import { logger } from '../utils/logger.js';
import {
    getEconomyData,
    getMaxBankCapacity,
    formatCurrency,
    getJobTierConfig,
    getShiftTypeConfig,
} from '../utils/economy.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import { wrapServiceClassMethods } from '../utils/serviceErrorBoundary.js';
import {
    changeBalance,
    changeBalanceWithMetadata,
    transferPouch,
    depositFunds,
    withdrawFunds,
} from './economyTransactionService.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MISSED_SHIFT_WINDOW_MS = 36 * 60 * 60 * 1000;

function getUtcDayKey(timestampMs = Date.now()) {
    const date = new Date(timestampMs);
    return `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}`;
}

function receiptFromMetadata(metadata, key) {
    const value = metadata?.[key];
    return value && typeof value === 'object' ? value : null;
}

class EconomyService {
    static DAILY_COOLDOWN = DAY_MS;
    static STREAK_GRACE_WINDOW = 48 * 60 * 60 * 1000;
    static WORK_COOLDOWN = 30 * 60 * 1000;
    static MINE_COOLDOWN = 60 * 60 * 1000;
    static FISH_COOLDOWN = 45 * 60 * 1000;
    static BEG_COOLDOWN = 30 * 60 * 1000;

    static DAILY_BASE_AMOUNT = 1000;
    static DAILY_STREAK_BONUS_PER_DAY = 150;
    static DAILY_MAX_STREAK_BONUS = 1500;
    static MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;

    static assertSafeBalance(value, context = {}) {
        if (!Number.isSafeInteger(value) || value < 0 || value > this.MAX_SAFE_INTEGER) {
            throw createError(
                'Invalid balance state',
                ErrorTypes.VALIDATION,
                'Operation would create an invalid account balance.',
                { value, ...context }
            );
        }
    }

    static async claimDaily(client, guildId, userId, options = {}) {
        const now = Number(options.now) || Date.now();
        const premiumBonusRate = Math.min(0.5, Math.max(0, Number(options.premiumBonusRate) || 0));
        const key = options.idempotencyKey || `daily:${userId}:${now}`;

        const transaction = await changeBalanceWithMetadata(client, {
            guildId,
            userId,
            amount: null,
            balanceType: 'pouch',
            direction: 'add',
            transactionType: 'daily_reward',
            description: 'Daily Crystal reward',
            idempotencyKey: key,
            metadataUpdater: (current) => {
                const metadata = { ...current };
                const lastDaily = Number(metadata.lastDaily) || 0;
                const remaining = lastDaily + this.DAILY_COOLDOWN - now;
                if (remaining > 0) {
                    throw createError(
                        'Daily cooldown active',
                        ErrorTypes.RATE_LIMIT,
                        `You need to wait before claiming daily again. Try again in **${this.formatDuration(remaining)}**.`,
                        { remaining, cooldownType: 'daily' }
                    );
                }

                const inventory = { ...(metadata.inventory || {}) };
                let streak = Number(metadata.dailyStreak) || 0;
                let streakShieldUsed = false;

                if (lastDaily > 0 && now - lastDaily > this.STREAK_GRACE_WINDOW) {
                    if ((Number(inventory.streak_shield) || 0) > 0) {
                        inventory.streak_shield -= 1;
                        streakShieldUsed = true;
                        streak += 1;
                    } else {
                        streak = 1;
                    }
                } else {
                    streak += 1;
                }

                const streakBonus = Math.min(
                    this.DAILY_MAX_STREAK_BONUS,
                    Math.max(0, (streak - 1) * this.DAILY_STREAK_BONUS_PER_DAY)
                );
                const tierConfig = getJobTierConfig(metadata.jobTier || 1);
                const tierBonus = Math.round(
                    this.DAILY_BASE_AMOUNT * ((tierConfig.tier - 1) * 0.1)
                );
                const baseEarned = this.DAILY_BASE_AMOUNT + streakBonus + tierBonus;
                const premiumBonus = Math.floor(baseEarned * premiumBonusRate);
                const totalEarned = baseEarned + premiumBonus;

                this.assertSafeBalance(totalEarned, { operation: 'claimDaily', userId, guildId });
                const receipt = {
                    earned: baseEarned,
                    streak,
                    streakBonus,
                    tierBonus,
                    premiumBonus,
                    totalEarned,
                    streakShieldUsed,
                    claimedAt: now,
                    nextClaimTime: now + this.DAILY_COOLDOWN,
                };

                return {
                    amount: totalEarned,
                    direction: 'add',
                    balanceType: 'pouch',
                    metadata: {
                        ...metadata,
                        inventory,
                        lastDaily: now,
                        dailyStreak: streak,
                        lastDailyReceipt: receipt,
                    },
                    result: receipt,
                };
            },
        });

        const receipt = transaction.result || receiptFromMetadata(transaction.metadata, 'lastDailyReceipt') || {};
        const currentBalance = transaction.balances?.pouchBalance ?? 0;
        const earned = Number(receipt.earned) || Number(transaction.transaction?.amount) || 0;
        const totalEarned = Number(receipt.totalEarned) || Number(transaction.transaction?.amount) || earned;

        logger.info('[ECONOMY] Daily reward processed', {
            guildId,
            userId,
            duplicate: transaction.duplicate,
            totalEarned,
            currentPouch: currentBalance,
        });

        return {
            duplicate: Boolean(transaction.duplicate),
            earned,
            streak: Number(receipt.streak ?? transaction.metadata?.dailyStreak) || 0,
            streakBonus: Number(receipt.streakBonus) || 0,
            tierBonus: Number(receipt.tierBonus) || 0,
            premiumBonus: Number(receipt.premiumBonus) || 0,
            streakShieldUsed: Boolean(receipt.streakShieldUsed),
            totalEarned,
            newWallet: currentBalance,
            nextClaimTime: new Date(Number(receipt.nextClaimTime) || (now + this.DAILY_COOLDOWN)),
        };
    }

    static async completeWorkShift(client, guildId, userId, options = {}) {
        const now = Number(options.now) || Date.now();
        const cooldownMs = options.cooldownMs ?? this.WORK_COOLDOWN;
        const key = options.idempotencyKey || `work:${userId}:${now}`;

        const transaction = await changeBalanceWithMetadata(client, {
            guildId,
            userId,
            amount: null,
            balanceType: 'pouch',
            direction: 'add',
            transactionType: 'work_reward',
            description: 'Employment shift payout',
            idempotencyKey: key,
            metadataUpdater: (current, balances, currentInventory, inventoryDetails) => {
                const metadata = { ...current };
                const lastWork = Number(metadata.lastWork) || 0;
                const inventory = { ...(metadata.inventory || {}) };
                const extraShifts = Number(inventory.extra_work) || 0;
                const laptop = inventoryDetails?.laptop;
                const hasLaptop = Boolean(
                    laptop &&
                    laptop.itemState?.equipped === true &&
                    (laptop.itemState.durability === null ||
                        laptop.itemState.durability === undefined ||
                        Number(laptop.itemState.durability) > 0)
                );
                const inventoryStateChanges = [];
                let usedConsumable = false;

                if (now < lastWork + cooldownMs) {
                    if (extraShifts > 0) {
                        inventory.extra_work = extraShifts - 1;
                        usedConsumable = true;
                    } else {
                        const remaining = lastWork + cooldownMs - now;
                        throw createError(
                            'Work cooldown active',
                            ErrorTypes.RATE_LIMIT,
                            `Your shift cooldown is still active! Wait **${this.formatDuration(remaining)}** or use an **Overtime Shift Pass**.`,
                            { timeRemaining: remaining, cooldownType: 'work' }
                        );
                    }
                }

                let currentTier = Number(metadata.jobTier || 1);
                let shiftsCompleted = Number(metadata.shiftsCompleted || 0);
                let shiftDays = Number(metadata.shiftDays || 0);
                let demoted = false;
                let demotionReason = null;
                let streakShieldSavedDemotion = false;

                if (lastWork > 0 && now - lastWork > MISSED_SHIFT_WINDOW_MS && currentTier > 1) {
                    if ((Number(inventory.streak_shield) || 0) > 0) {
                        inventory.streak_shield -= 1;
                        streakShieldSavedDemotion = true;
                    } else {
                        currentTier -= 1;
                        shiftsCompleted = 0;
                        shiftDays = 0;
                        demoted = true;
                        demotionReason = 'Missed scheduled shift window';
                    }
                }

                const tierConfig = getJobTierConfig(currentTier);
                const shiftConfig = getShiftTypeConfig(options.shiftType);
                const roleTitle = metadata.jobRole || tierConfig.roles[
                    Math.floor(Math.random() * tierConfig.roles.length)
                ];
                const basePay = Math.floor(
                    Math.random() * (tierConfig.maxPay - tierConfig.minPay + 1)
                ) + tierConfig.minPay;
                let earned = Math.round(basePay * shiftConfig.payMultiplier);
                let laptopBonusApplied = false;
                if (hasLaptop) {
                    earned = Math.round(earned * 1.5);
                    laptopBonusApplied = true;
                    if (laptop.itemState.durability !== null &&
                        laptop.itemState.durability !== undefined) {
                        const nextDurability = Math.max(0, Number(laptop.itemState.durability) - 1);
                        inventoryStateChanges.push({
                            itemId: 'laptop',
                            patch: {
                                durability: nextDurability,
                                ...(nextDurability === 0 ? { equipped: false } : {}),
                            },
                        });
                    }
                }

                shiftsCompleted += shiftConfig.shiftCredit;
                const todayKey = getUtcDayKey(now);
                if (metadata.lastShiftDayKey !== todayKey) {
                    shiftDays += 1;
                    metadata.lastShiftDayKey = todayKey;
                }

                let promoted = false;
                let newTierConfig = tierConfig;
                if (
                    tierConfig.shiftsToPromote !== null &&
                    tierConfig.daysToPromote !== null &&
                    shiftsCompleted >= tierConfig.shiftsToPromote &&
                    shiftDays >= tierConfig.daysToPromote
                ) {
                    currentTier += 1;
                    shiftsCompleted = 0;
                    shiftDays = 0;
                    promoted = true;
                    newTierConfig = getJobTierConfig(currentTier);
                }

                this.assertSafeBalance(earned, { operation: 'completeWorkShift', userId, guildId });
                const nextMetadata = {
                    ...metadata,
                    lastWork: now,
                    jobTier: currentTier,
                    jobRole: promoted ? newTierConfig.roles[0] : roleTitle,
                    shiftsCompleted,
                    shiftDays,
                    inventory,
                };
                const receipt = {
                    earned,
                    jobRole: nextMetadata.jobRole,
                    tier: currentTier,
                    tierTitle: (promoted ? newTierConfig : tierConfig).title,
                    shiftLabel: shiftConfig.label,
                    shiftsCompleted,
                    shiftDays,
                    shiftsNeeded: (promoted ? newTierConfig : tierConfig).shiftsToPromote,
                    daysNeeded: (promoted ? newTierConfig : tierConfig).daysToPromote,
                    promoted,
                    demoted,
                    demotionReason,
                    streakShieldSavedDemotion,
                    usedConsumable,
                    laptopBonusApplied,
                    nextWorkTimestamp: now + cooldownMs,
                    completedAt: now,
                };
                nextMetadata.lastWorkReceipt = receipt;

                return {
                    amount: earned,
                    direction: 'add',
                    balanceType: 'pouch',
                    metadata: nextMetadata,
                    inventoryStateChanges,
                    result: receipt,
                };
            },
        });

        const receipt = transaction.result || receiptFromMetadata(transaction.metadata, 'lastWorkReceipt') || {};
        const currentBalance = transaction.balances?.pouchBalance ?? 0;
        const earned = Number(receipt.earned) || Number(transaction.transaction?.amount) || 0;
        logger.info('[ECONOMY] Work shift processed', {
            guildId,
            userId,
            duplicate: transaction.duplicate,
            earned,
            currentPouch: currentBalance,
        });

        return {
            duplicate: Boolean(transaction.duplicate),
            ...receipt,
            earned,
            newWallet: currentBalance,
            tier: Number(receipt.tier ?? transaction.metadata?.jobTier) || 1,
            shiftsCompleted: Number(receipt.shiftsCompleted ?? transaction.metadata?.shiftsCompleted) || 0,
            shiftDays: Number(receipt.shiftDays ?? transaction.metadata?.shiftDays) || 0,
            nextWorkTimestamp: Number(receipt.nextWorkTimestamp) || (now + cooldownMs),
        };
    }

    static async transferMoney(client, guildId, senderId, receiverId, amount, idempotencyKey = null) {
        this.validateAmount(amount, { operation: 'transfer', senderId, receiverId });
        if (senderId === receiverId) {
            throw createError('Cannot pay self', ErrorTypes.VALIDATION, 'You cannot pay yourself.');
        }
        const result = await transferPouch(client, {
            guildId,
            fromUserId: senderId,
            toUserId: receiverId,
            amount,
            description: `Crystal transfer to ${receiverId}`,
            idempotencyKey,
        });
        return {
            senderNewBalance: result.senderBalances.pouchBalance,
            receiverNewBalance: result.receiverBalances.pouchBalance,
            duplicate: Boolean(result.duplicate),
        };
    }

    static async addMoney(client, guildId, userId, amount, source = 'unknown', idempotencyKey = null) {
        this.validateAmount(amount, { operation: 'addMoney', userId, source });
        const result = await changeBalance(client, {
            guildId,
            userId,
            amount,
            balanceType: 'pouch',
            direction: 'add',
            transactionType: 'reward',
            description: String(source).slice(0, 250),
            idempotencyKey,
        });
        const data = await getEconomyData(client, guildId, userId);
        return {
            ...data,
            wallet: result.balances.pouchBalance,
            bank: result.balances.bankBalance,
            pouchBalance: result.balances.pouchBalance,
            bankBalance: result.balances.bankBalance,
            duplicate: Boolean(result.duplicate),
        };
    }

    static async removeMoney(client, guildId, userId, amount, reason = 'unknown', idempotencyKey = null) {
        this.validateAmount(amount, { operation: 'removeMoney', userId, reason });
        const result = await changeBalance(client, {
            guildId,
            userId,
            amount,
            balanceType: 'pouch',
            direction: 'remove',
            transactionType: 'spend',
            description: String(reason).slice(0, 250),
            idempotencyKey,
        });
        const data = await getEconomyData(client, guildId, userId);
        return {
            ...data,
            wallet: result.balances.pouchBalance,
            bank: result.balances.bankBalance,
            pouchBalance: result.balances.pouchBalance,
            bankBalance: result.balances.bankBalance,
            duplicate: Boolean(result.duplicate),
        };
    }

    static async depositToBank(client, guildId, userId, amount, idempotencyKey = null) {
        this.validateAmount(amount, { operation: 'deposit', userId });
        const userData = await getEconomyData(client, guildId, userId);
        const maxBank = getMaxBankCapacity(userData);
        const result = await depositFunds(client, guildId, userId, amount, idempotencyKey, maxBank);
        const data = await getEconomyData(client, guildId, userId);
        return {
            ...data,
            wallet: result.balances.pouchBalance,
            bank: result.balances.bankBalance,
            pouchBalance: result.balances.pouchBalance,
            bankBalance: result.balances.bankBalance,
            duplicate: Boolean(result.duplicate),
        };
    }

    static async withdrawFromBank(client, guildId, userId, amount, idempotencyKey = null) {
        this.validateAmount(amount, { operation: 'withdraw', userId });
        const result = await withdrawFunds(client, guildId, userId, amount, idempotencyKey);
        const data = await getEconomyData(client, guildId, userId);
        return {
            ...data,
            wallet: result.balances.pouchBalance,
            bank: result.balances.bankBalance,
            pouchBalance: result.balances.pouchBalance,
            bankBalance: result.balances.bankBalance,
            duplicate: Boolean(result.duplicate),
        };
    }

    static checkCooldown(userData, action, cooldownMs) {
        const lastActionField = `last${action.charAt(0).toUpperCase()}${action.slice(1)}`;
        const lastTime = Number(userData[lastActionField]) || 0;
        const remaining = Math.max(0, lastTime + cooldownMs - Date.now());
        return {
            isOnCooldown: remaining > 0,
            remaining,
            formatted: this.formatDuration(remaining),
            nextAvailable: new Date(lastTime + cooldownMs),
        };
    }

    static validateAmount(amount, context = {}) {
        if (!Number.isSafeInteger(amount) || amount <= 0) {
            throw createError(
                'Invalid amount',
                ErrorTypes.VALIDATION,
                'Amount must be a positive whole number.',
                context
            );
        }
    }

    static formatDuration(ms) {
        const totalSeconds = Math.max(0, Math.floor(ms / 1000));
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
        if (minutes > 0) return `${minutes}m ${seconds}s`;
        return `${seconds}s`;
    }

    static formatCooldownDisplay(ms) {
        return `**${this.formatDuration(ms)}**`;
    }
}

wrapServiceClassMethods(EconomyService, (methodName) => ({
    service: 'EconomyService',
    operation: methodName,
    message: `Economy service operation failed: ${methodName}`,
    userMessage: 'An economy operation failed. Please try again in a moment.',
}));

export default EconomyService;
