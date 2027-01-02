import { pgConfig } from '../config/database/postgres.js';
import { getItemDefinition } from '../config/economy/itemCatalog.js';
import { validateDiscordId } from '../utils/validation.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import { ensureEconomyAccount } from './economyAccountService.js';
import {
    getInventory,
    getInventoryDetails,
    getInventoryDetailsForUpdate,
    applyInventoryChangesInTransaction,
} from './economyInventoryService.js';
import { recordProgressEventInTransaction } from './economyProgressionService.js';

const ACCOUNTS = pgConfig.tables.economy_accounts;
const LEDGER = pgConfig.tables.economy_transactions;

function ids(guildId, userId) {
    const guild = validateDiscordId(guildId, 'guildId');
    const user = validateDiscordId(userId, 'userId');
    if (!guild || !user) {
        throw createError('Invalid sale identifiers', ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.');
    }
    return { guildId: guild, userId: user };
}

function poolFor(client) {
    const pool = client?.db?.pool;
    if (!pool?.connect) {
        throw createError('Database unavailable', ErrorTypes.DATABASE,
            'The selling service is temporarily unavailable.');
    }
    return pool;
}

function quote(item, quantity) {
    const bonusRate = Math.min(0.2, Math.max(0, Number(item.sellBonusRate) || 0));
    const baseUnitValue = Number(item.baseValue);
    const payoutPerItem = Math.floor(baseUnitValue * (1 + bonusRate));
    const payout = payoutPerItem * quantity;
    if (!Number.isSafeInteger(payout) || payout <= 0) {
        throw createError('Invalid sale value', ErrorTypes.CONFIGURATION,
            'This item has an invalid sale value.');
    }
    return { baseUnitValue, bonusRate, payoutPerItem, payout };
}

export async function getSaleQuote(client, guildId, userId, itemId, quantity = 1) {
    const safeIds = ids(guildId, userId);
    const item = getItemDefinition(String(itemId || '').trim().toLowerCase());
    if (!item?.sellable || !Number.isSafeInteger(item.baseValue) || item.baseValue <= 0 || item.bound) {
        throw createError('Item cannot be sold', ErrorTypes.USER_INPUT,
            'That item is not eligible for sale.');
    }
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999) {
        throw createError('Invalid sale quantity', ErrorTypes.VALIDATION,
            'Choose a quantity between 1 and 999.');
    }
    const details = await getInventoryDetails(client, safeIds.guildId, safeIds.userId);
    const owned = Number(details[item.id]?.quantity) || 0;
    if (owned < quantity) {
        throw createError('Insufficient item quantity', ErrorTypes.USER_INPUT,
            `You own ${owned} ${item.name}; you cannot sell ${quantity}.`);
    }
    if (item.equipmentSlot && details[item.id]?.itemState?.equipped) {
        throw createError('Equipped item cannot be sold', ErrorTypes.USER_INPUT,
            `Unequip ${item.name} with /use before selling it.`);
    }
    const values = quote(item, quantity);
    return { item, quantity, owned, ...values };
}

export async function sellInventoryItem(client, {
    guildId,
    userId,
    itemId,
    quantity = 1,
    idempotencyKey,
}) {
    const safeIds = ids(guildId, userId);
    const normalizedItemId = String(itemId || '').trim().toLowerCase();
    const item = getItemDefinition(normalizedItemId);
    if (!item?.sellable || !Number.isSafeInteger(item.baseValue) || item.baseValue <= 0 || item.bound) {
        throw createError('Item cannot be sold', ErrorTypes.USER_INPUT,
            'That item is not eligible for sale.');
    }
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999) {
        throw createError('Invalid sale quantity', ErrorTypes.VALIDATION,
            'Choose a quantity between 1 and 999.');
    }
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.length || idempotencyKey.length > 128) {
        throw createError('Invalid sale request', ErrorTypes.VALIDATION,
            'This sale request could not be validated.');
    }

    await ensureEconomyAccount(client, safeIds.guildId, safeIds.userId);
    await getInventory(client, safeIds.guildId, safeIds.userId);
    const dbClient = await poolFor(client).connect();

    try {
        await dbClient.query('BEGIN');
        const account = await dbClient.query(
            `SELECT pouch_balance, bank_balance
             FROM ${ACCOUNTS}
             WHERE guild_id = $1 AND user_id = $2
             FOR UPDATE`,
            [safeIds.guildId, safeIds.userId]
        );
        if (!account.rows.length) {
            throw createError('Economy account missing', ErrorTypes.DATABASE,
                'Your Crystal account could not be loaded.');
        }

        const existing = await dbClient.query(
            `SELECT id, amount, description
             FROM ${LEDGER}
             WHERE guild_id = $1 AND idempotency_key = $2
             LIMIT 1`,
            [safeIds.guildId, idempotencyKey]
        );
        const records = await getInventoryDetailsForUpdate(dbClient, safeIds.guildId, safeIds.userId);
        const record = records[normalizedItemId];
        const pouchBefore = Number(account.rows[0].pouch_balance);

        if (existing.rows.length) {
            await dbClient.query('COMMIT');
            const description = String(existing.rows[0].description || '');
            const bonusMatch = description.match(/bonus=([0-9]+(?:\.[0-9]+)?)%/i);
            const baseMatch = description.match(/base=([0-9]+)/i);
            const quantityMatch = description.match(/x([0-9]+)/i);
            return {
                duplicate: true,
                transactionId: existing.rows[0].id,
                payout: Number(existing.rows[0].amount),
                description,
                bonusRate: bonusMatch ? Number(bonusMatch[1]) / 100 : 0,
                baseUnitValue: baseMatch ? Number(baseMatch[1]) : null,
                quantity: quantityMatch ? Number(quantityMatch[1]) : quantity,
                pouchBalance: pouchBefore,
            };
        }

        if (!record || record.quantity < quantity) {
            throw createError('Insufficient item quantity', ErrorTypes.USER_INPUT,
                `You do not own ${quantity} ${item.name}.`);
        }
        if (item.equipmentSlot && record.itemState?.equipped) {
            throw createError('Equipped item cannot be sold', ErrorTypes.USER_INPUT,
                `Unequip ${item.name} with /use before selling it.`);
        }

        const values = quote(item, quantity);
        const description = `Sale: ${item.id} x${quantity}; base=${values.baseUnitValue}; bonus=${(values.bonusRate * 100).toFixed(1)}%; payout=${values.payout}`;
        const ledger = await dbClient.query(
            `INSERT INTO ${LEDGER}
                (guild_id, user_id, transaction_type, amount, balance_type,
                 description, idempotency_key)
             VALUES ($1, $2, 'item_sale', $3, 'pouch', $4, $5)
             ON CONFLICT (guild_id, idempotency_key)
             WHERE idempotency_key IS NOT NULL
             DO NOTHING
             RETURNING id`,
            [safeIds.guildId, safeIds.userId, values.payout, description, idempotencyKey]
        );
        if (!ledger.rows.length) {
            throw createError('Duplicate sale request', ErrorTypes.VALIDATION,
                'This sale was already processed.');
        }

        const balanceUpdate = await dbClient.query(
            `UPDATE ${ACCOUNTS}
             SET pouch_balance = pouch_balance + $3,
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2
             RETURNING pouch_balance`,
            [safeIds.guildId, safeIds.userId, values.payout]
        );

        await applyInventoryChangesInTransaction(
            dbClient,
            safeIds.guildId,
            safeIds.userId,
            [{ itemId: normalizedItemId, quantityDelta: -quantity }]
        );
        await recordProgressEventInTransaction(
            dbClient,
            safeIds.guildId,
            safeIds.userId,
            'item_sale',
            { currencyEarned: values.payout }
        );

        await dbClient.query('COMMIT');
        return {
            duplicate: false,
            transactionId: ledger.rows[0].id,
            item,
            quantity,
            ...values,
            pouchBalance: Number(balanceUpdate.rows[0].pouch_balance),
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export default { getSaleQuote, sellInventoryItem };
