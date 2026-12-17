import { logger } from '../utils/logger.js';
import {
  getEconomyData,
  setEconomyData,
  getMaxBankCapacity,
  formatCurrency,
  getJobTierConfig,
  getShiftTypeConfig,
} from '../utils/economy.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import { wrapServiceClassMethods } from '../utils/serviceErrorBoundary.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MISSED_SHIFT_WINDOW_MS = 36 * 60 * 60 * 1000;

function getUtcDayKey(timestampMs = Date.now()) {
  const d = new Date(timestampMs);
  return `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
}

class EconomyService {
  static DAILY_COOLDOWN = DAY_MS;
  static STREAK_GRACE_WINDOW = 48 * 60 * 60 * 1000;
  static WORK_COOLDOWN = 30 * 60 * 1000;
  static GAMBLE_COOLDOWN = 5 * 60 * 1000;
  static CRIME_COOLDOWN = 60 * 60 * 1000;
  static ROB_COOLDOWN = 4 * 60 * 60 * 1000;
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
        "Invalid balance state",
        ErrorTypes.VALIDATION,
        "Operation would create an invalid account balance.",
        { value, ...context }
      );
    }
  }

  static async claimDaily(client, guildId, userId) {
    logger.debug(`[ECONOMY_SERVICE] claimDaily requested`, { userId, guildId });

    const userData = await getEconomyData(client, guildId, userId);
    if (!userData) {
      logger.error(`[ECONOMY_SERVICE] Failed to load economy data for daily`);
      throw createError(
        "Failed to load economy data",
        ErrorTypes.DATABASE,
        "Failed to load your economy data. Please try again later.",
        { userId, guildId }
      );
    }

    const now = Date.now();
    const lastDaily = userData.lastDaily || 0;
    const remaining = lastDaily + this.DAILY_COOLDOWN - now;

    if (remaining > 0) {
      logger.warn(`[ECONOMY_SERVICE] Daily cooldown active`, {
        userId,
        timeRemaining: remaining
      });
      throw createError(
        "Daily cooldown active",
        ErrorTypes.RATE_LIMIT,
        `You need to wait before claiming daily again. Try again in **${this.formatDuration(remaining)}**.`,
        { remaining, cooldownType: 'daily' }
      );
    }

    const inventory = userData.inventory || {};
    let streak = Number(userData.dailyStreak || 0);
    let streakShieldUsed = false;

    if (lastDaily > 0 && now - lastDaily > this.STREAK_GRACE_WINDOW) {
      if ((inventory.streak_shield || 0) > 0) {
        inventory.streak_shield -= 1;
        userData.inventory = inventory;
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

    const tierConfig = getJobTierConfig(userData.jobTier || 1);
    const tierBonus = Math.round(this.DAILY_BASE_AMOUNT * ((tierConfig.tier - 1) * 0.1));
    const earned = this.DAILY_BASE_AMOUNT + streakBonus + tierBonus;

    const nextWallet = (userData.wallet || 0) + earned;
    this.assertSafeBalance(nextWallet, { operation: 'claimDaily', userId, guildId });

    userData.wallet = nextWallet;
    userData.lastDaily = now;
    userData.dailyStreak = streak;

    try {
      await setEconomyData(client, guildId, userId, userData);

      logger.info(`[ECONOMY_TRANSACTION] Daily claimed`, {
        userId,
        guildId,
        amount: earned,
        streak,
        streakShieldUsed,
        newWallet: userData.wallet,
        timestamp: new Date().toISOString(),
        source: 'claim_daily'
      });

      return {
        earned,
        streak,
        streakBonus,
        tierBonus,
        streakShieldUsed,
        newWallet: userData.wallet,
        nextClaimTime: new Date(now + this.DAILY_COOLDOWN)
      };
    } catch (error) {
      logger.error(`[ECONOMY_SERVICE] Failed to save daily claim`, error, {
        userId,
        guildId,
        amount: earned
      });
      throw createError(
        "Failed to save daily claim",
        ErrorTypes.DATABASE,
        "Failed to process your daily. Please try again.",
        { userId, guildId }
      );
    }
  }

  static async completeWorkShift(client, guildId, userId, options = {}) {
    const now = Date.now();
    const userData = await getEconomyData(client, guildId, userId);
    if (!userData) {
      throw createError(
        "Failed to load economy data for work",
        ErrorTypes.DATABASE,
        "Failed to load your economy data. Please try again later.",
        { userId, guildId }
      );
    }

    const cooldownMs = options.cooldownMs ?? this.WORK_COOLDOWN;
    const lastWork = userData.lastWork || 0;
    const inventory = { ...(userData.inventory || {}) };
    const extraShifts = inventory.extra_work || 0;
    const hasLaptop = (inventory.laptop || 0) > 0;

    let usedConsumable = false;
    if (now < lastWork + cooldownMs) {
      if (extraShifts > 0) {
        inventory.extra_work = extraShifts - 1;
        usedConsumable = true;
      } else {
        const remaining = lastWork + cooldownMs - now;
        throw createError(
          "Work cooldown active",
          ErrorTypes.RATE_LIMIT,
          `Your shift cooldown is still active! Wait **${this.formatDuration(remaining)}** or use an **Overtime Shift Pass**.`,
          { timeRemaining: remaining, cooldownType: 'work' }
        );
      }
    }

    let currentTier = Number(userData.jobTier || 1);
    let shiftsCompleted = Number(userData.shiftsCompleted || 0);
    let shiftDays = Number(userData.shiftDays || 0);
    let demoted = false;
    let demotionReason = null;
    let streakShieldSavedDemotion = false;

    if (lastWork > 0 && now - lastWork > MISSED_SHIFT_WINDOW_MS && currentTier > 1) {
      if ((inventory.streak_shield || 0) > 0) {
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
    const roleTitle = userData.jobRole || tierConfig.roles[Math.floor(Math.random() * tierConfig.roles.length)];

    const basePay = Math.floor(Math.random() * (tierConfig.maxPay - tierConfig.minPay + 1)) + tierConfig.minPay;
    let earned = Math.round(basePay * shiftConfig.payMultiplier);

    let laptopBonusApplied = false;
    if (hasLaptop) {
      earned = Math.round(earned * 1.5);
      laptopBonusApplied = true;
    }

    shiftsCompleted += shiftConfig.shiftCredit;
    const todayKey = getUtcDayKey(now);
    if (userData.lastShiftDayKey !== todayKey) {
      shiftDays += 1;
      userData.lastShiftDayKey = todayKey;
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

    const nextWallet = (userData.wallet || 0) + earned;
    this.assertSafeBalance(nextWallet, { operation: 'completeWorkShift', userId, guildId });

    userData.wallet = nextWallet;
    userData.lastWork = now;
    userData.jobTier = currentTier;
    userData.jobRole = promoted ? newTierConfig.roles[0] : roleTitle;
    userData.shiftsCompleted = shiftsCompleted;
    userData.shiftDays = shiftDays;
    userData.inventory = inventory;

    await setEconomyData(client, guildId, userId, userData);

    logger.info(`[ECONOMY_TRANSACTION] Work shift completed`, {
      userId,
      guildId,
      earned,
      jobRole: userData.jobRole,
      tier: currentTier,
      shiftType: shiftConfig.id,
      promoted,
      demoted,
      usedConsumable,
      laptopBonusApplied,
      newWallet: userData.wallet,
    });

    return {
      earned,
      jobRole: userData.jobRole,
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
      newWallet: userData.wallet,
      nextWorkTimestamp: now + cooldownMs,
    };
  }

  static async transferMoney(client, guildId, senderId, receiverId, amount) {
    logger.debug(`[ECONOMY_SERVICE] transferMoney requested`, {
      senderId,
      receiverId,
      amount,
      guildId
    });

    if (amount <= 0) {
      throw createError(
        "Invalid transfer amount",
        ErrorTypes.VALIDATION,
        "Amount must be greater than zero.",
        { amount, senderId }
      );
    }

    if (senderId === receiverId) {
      throw createError(
        "Cannot pay self",
        ErrorTypes.VALIDATION,
        "You cannot pay yourself.",
        { senderId, receiverId }
      );
    }

    this.validateAmount(amount, { operation: 'transfer', senderId, receiverId });

    const [senderData, receiverData] = await Promise.all([
      getEconomyData(client, guildId, senderId),
      getEconomyData(client, guildId, receiverId)
    ]);

    if (!senderData || !receiverData) {
      logger.error(`[ECONOMY_SERVICE] Failed to load economy data for transfer`, {
        senderLoaded: !!senderData,
        receiverLoaded: !!receiverData
      });
      throw createError(
        "Failed to load economy data",
        ErrorTypes.DATABASE,
        "Failed to load economy data. Please try again later.",
        { senderId, receiverId, guildId }
      );
    }

    if (senderData.wallet < amount) {
      logger.warn(`[ECONOMY_SERVICE] Insufficient funds for transfer`, {
        senderId,
        required: amount,
        available: senderData.wallet
      });
      throw createError(
        "Insufficient funds",
        ErrorTypes.VALIDATION,
        `You only have **${formatCurrency(senderData.wallet)}** in cash.`,
        { required: amount, available: senderData.wallet, senderId }
      );
    }

    const walletBefore = senderData.wallet;
    const senderNext = (senderData.wallet || 0) - amount;
    const receiverNext = (receiverData.wallet || 0) + amount;

    this.assertSafeBalance(senderNext, { operation: 'transfer.sender', senderId, amount });
    this.assertSafeBalance(receiverNext, { operation: 'transfer.receiver', receiverId, amount });

    senderData.wallet = senderNext;
    receiverData.wallet = receiverNext;

    try {
      await setEconomyData(client, guildId, senderId, senderData);

      try {
        await setEconomyData(client, guildId, receiverId, receiverData);
      } catch (receiverError) {
        logger.error(`[ECONOMY_CRITICAL] Failed to credit receiver ${receiverId}. Attempting rollback for sender ${senderId}...`, receiverError);

        senderData.wallet = walletBefore;
        try {
          await setEconomyData(client, guildId, senderId, senderData);
          logger.info(`[ECONOMY_ROLLBACK] Successfully rolled back sender ${senderId} after receiver credit failure.`);
        } catch (rollbackError) {
          logger.error(`[ECONOMY_FATAL] ROLLBACK FAILED for sender ${senderId}! Data is now inconsistent.`, rollbackError);
        }

        throw receiverError;
      }

      logger.info(`[ECONOMY_TRANSACTION] Money transferred`, {
        type: 'transfer',
        senderId,
        receiverId,
        guildId,
        amount,
        senderNewBalance: senderData.wallet,
        receiverNewBalance: receiverData.wallet,
        timestamp: new Date().toISOString()
      });

      return {
        senderNewBalance: senderData.wallet,
        receiverNewBalance: receiverData.wallet
      };
    } catch (error) {
      logger.error(`[ECONOMY_SERVICE] Transfer execution failed, DATA MAY BE INCONSISTENT`, error, {
        senderId,
        receiverId,
        amount,
        guildId,
        senderBefore: walletBefore,
        senderAfter: senderData.wallet,
        receiverAfter: receiverData.wallet
      });
      throw createError(
        "Failed to save transfer",
        ErrorTypes.DATABASE,
        "Failed to process transfer. Please try again.",
        { senderId, receiverId, amount }
      );
    }
  }

  static async addMoney(client, guildId, userId, amount, source = 'unknown') {
    if (amount <= 0) {
      throw createError(
        "Invalid amount",
        ErrorTypes.VALIDATION,
        "Amount must be positive",
        { amount, userId, source }
      );
    }

    this.validateAmount(amount, { operation: 'addMoney', userId, source });

    const userData = await getEconomyData(client, guildId, userId);
    const balanceBefore = userData.wallet || 0;
    const nextWallet = balanceBefore + amount;
    this.assertSafeBalance(nextWallet, { operation: 'addMoney', userId, source, amount });
    userData.wallet = nextWallet;

    await setEconomyData(client, guildId, userId, userData);

    logger.info(`[ECONOMY_TRANSACTION] Money added`, {
      userId,
      guildId,
      amount,
      source,
      balanceBefore,
      balanceAfter: userData.wallet,
      delta: amount,
      timestamp: new Date().toISOString()
    });

    return userData;
  }

  static async removeMoney(client, guildId, userId, amount, reason = 'unknown') {
    if (amount <= 0) {
      throw createError(
        "Invalid amount",
        ErrorTypes.VALIDATION,
        "Amount must be positive",
        { amount, userId, reason }
      );
    }

    this.validateAmount(amount, { operation: 'removeMoney', userId, reason });

    const userData = await getEconomyData(client, guildId, userId);
    const balanceBefore = userData.wallet || 0;

    if (balanceBefore < amount) {
      throw createError(
        "Insufficient funds",
        ErrorTypes.VALIDATION,
        `You only have **${formatCurrency(balanceBefore)}**.`,
        { required: amount, available: balanceBefore, reason }
      );
    }

    userData.wallet = balanceBefore - amount;

    await setEconomyData(client, guildId, userId, userData);

    logger.info(`[ECONOMY_TRANSACTION] Money removed`, {
      userId,
      guildId,
      amount,
      reason,
      balanceBefore,
      balanceAfter: userData.wallet,
      delta: -amount,
      timestamp: new Date().toISOString()
    });

    return userData;
  }

  static async depositToBank(client, guildId, userId, amount) {
    this.validateAmount(amount, { operation: 'deposit', userId });

    const userData = await getEconomyData(client, guildId, userId);
    const maxBank = getMaxBankCapacity(userData);

    if (userData.wallet < amount) {
      throw createError(
        "Insufficient cash",
        ErrorTypes.VALIDATION,
        `You only have **${formatCurrency(userData.wallet)}** in cash.`,
        { required: amount, available: userData.wallet }
      );
    }

    const currentBank = userData.bank || 0;
    if (currentBank + amount > maxBank) {
      throw createError(
        "Bank capacity exceeded",
        ErrorTypes.VALIDATION,
        `Your bank can only hold **${formatCurrency(maxBank)}**. You would exceed capacity by **${formatCurrency(currentBank + amount - maxBank)}**.`,
        { capacity: maxBank, current: currentBank, requested: amount }
      );
    }

    const nextWallet = userData.wallet - amount;
    const nextBank = (userData.bank || 0) + amount;

    this.assertSafeBalance(nextWallet, { operation: 'deposit.wallet', userId, amount });
    this.assertSafeBalance(nextBank, { operation: 'deposit.bank', userId, amount });

    userData.wallet = nextWallet;
    userData.bank = nextBank;

    await setEconomyData(client, guildId, userId, userData);

    logger.info(`[ECONOMY_TRANSACTION] Money deposited to bank`, {
      userId,
      guildId,
      amount,
      walletAfter: userData.wallet,
      bankAfter: userData.bank,
      timestamp: new Date().toISOString()
    });

    return userData;
  }

  static async withdrawFromBank(client, guildId, userId, amount) {
    this.validateAmount(amount, { operation: 'withdraw', userId });

    const userData = await getEconomyData(client, guildId, userId);
    const bank = userData.bank || 0;

    if (bank < amount) {
      throw createError(
        "Insufficient bank balance",
        ErrorTypes.VALIDATION,
        `You only have **${formatCurrency(bank)}** in your bank.`,
        { required: amount, available: bank }
      );
    }

    const nextWallet = (userData.wallet || 0) + amount;
    const nextBank = bank - amount;

    this.assertSafeBalance(nextWallet, { operation: 'withdraw.wallet', userId, amount });
    this.assertSafeBalance(nextBank, { operation: 'withdraw.bank', userId, amount });

    userData.wallet = nextWallet;
    userData.bank = nextBank;

    await setEconomyData(client, guildId, userId, userData);

    logger.info(`[ECONOMY_TRANSACTION] Money withdrawn from bank`, {
      userId,
      guildId,
      amount,
      walletAfter: userData.wallet,
      bankAfter: userData.bank,
      timestamp: new Date().toISOString()
    });

    return userData;
  }

  static checkCooldown(userData, action, cooldownMs) {
    const lastActionField = `last${action.charAt(0).toUpperCase() + action.slice(1)}`;
    const lastTime = userData[lastActionField] || 0;
    const now = Date.now();
    const remaining = Math.max(0, lastTime + cooldownMs - now);

    return {
      isOnCooldown: remaining > 0,
      remaining,
      formatted: this.formatDuration(remaining),
      nextAvailable: new Date(lastTime + cooldownMs)
    };
  }

  static validateAmount(amount, context = {}) {
    if (!Number.isInteger(amount)) {
      throw createError(
        "Invalid amount - not an integer",
        ErrorTypes.VALIDATION,
        "Amount must be a whole number",
        context
      );
    }

    if (amount <= 0) {
      throw createError(
        "Invalid amount - not positive",
        ErrorTypes.VALIDATION,
        "Amount must be positive",
        context
      );
    }

    if (amount > this.MAX_SAFE_INTEGER) {
      logger.error(`[ECONOMY] Amount exceeds MAX_SAFE_INTEGER`, { amount, context });
      throw createError(
        "Amount too large",
        ErrorTypes.VALIDATION,
        "The amount is too large to process",
        context
      );
    }
  }

  static formatDuration(ms) {
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
      return `${hours}h ${minutes}m ${seconds}s`;
    }
    if (minutes > 0) {
      return `${minutes}m ${seconds}s`;
    }
    return `${seconds}s`;
  }

  static formatCooldownDisplay(ms) {
    const duration = this.formatDuration(ms);
    return `**${duration}**`;
  }
}

wrapServiceClassMethods(EconomyService, (methodName) => ({
  service: 'EconomyService',
  operation: methodName,
  message: `Economy service operation failed: ${methodName}`,
  userMessage: 'An economy operation failed. Please try again in a moment.'
}));

export default EconomyService;
