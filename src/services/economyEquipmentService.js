import { pgConfig } from '../config/database/postgres.js';
import { validateDiscordId } from '../utils/validation.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';
import { getItemDefinition } from '../config/economy/itemCatalog.js';
import { ensureEconomyAccount } from './economyAccountService.js';
import { getEconomyData } from '../utils/economy.js';
import {
    getInventory,
    getInventoryDetails,
    getInventoryDetailsForUpdate,
    applyInventoryChangesInTransaction,
} from './economyInventoryService.js';
import { recordProgressEventInTransaction } from './economyProgressionService.js';

const ACCOUNTS = pgConfig.tables.economy_accounts;
const INVENTORY = pgConfig.tables.economy_inventory;
const LEDGER = pgConfig.tables.economy_transactions;

function validateIds(guildId, userId) {
    const guild = validateDiscordId(guildId, 'guildId');
    const user = validateDiscordId(userId, 'userId');
    if (!guild || !user) {
        throw createError('Invalid equipment identifiers', ErrorTypes.VALIDATION,
            'The server or member identifier is invalid.');
    }
    return { guildId: guild, userId: user };
}

function getPool(client) {
    const pool = client?.db?.pool;
    if (!pool || typeof pool.connect !== 'function') {
        throw createError('Database unavailable', ErrorTypes.DATABASE,
            'Equipment upgrades are temporarily unavailable.');
    }
    return pool;
}

export async function getEquipmentUpgradeQuote(client, guildId, userId, itemId) {
    const ids = validateIds(guildId, userId);
    const normalizedId = String(itemId || '').trim().toLowerCase();
    const definition = getItemDefinition(normalizedId);
    if (!definition?.equipmentSlot || !Array.isArray(definition.upgradePlan) || !definition.upgradePlan.length) {
        throw createError('Item cannot be upgraded', ErrorTypes.USER_INPUT,
            'Choose an owned equipment item with an available upgrade path.');
    }
    const details = await getInventoryDetails(client, ids.guildId, ids.userId);
    const record = details[normalizedId];
    if (!record || record.quantity < 1) {
        throw createError('Equipment not owned', ErrorTypes.USER_INPUT,
            `You do not own ${definition.name}.`);
    }
    const currentLevel = Math.max(0, Number(record.itemState?.upgradeLevel) || 0);
    const nextUpgrade = definition.upgradePlan[currentLevel];
    if (!nextUpgrade) {
        throw createError('Maximum upgrade reached', ErrorTypes.USER_INPUT,
            `${definition.name} is already at its maximum upgrade level.`);
    }
    const account = await getEconomyData(client, ids.guildId, ids.userId);
    const materials = (nextUpgrade.materials || []).map((material) => ({
        itemId: material.itemId,
        name: getItemDefinition(material.itemId)?.name || material.itemId,
        required: Number(material.quantity),
        owned: Number(details[material.itemId]?.quantity) || 0,
    }));
    return {
        item: definition,
        currentLevel,
        nextLevel: currentLevel + 1,
        cost: Number(nextUpgrade.crystalCost),
        bonus: Number(nextUpgrade.bonus),
        materials,
        pouchBalance: Number(account.pouchBalance) || 0,
        affordable: Number(account.pouchBalance) >= Number(nextUpgrade.crystalCost) &&
            materials.every((material) => material.owned >= material.required),
    };
}

export async function upgradeEquipment(client, {
    guildId,
    userId,
    itemId,
    idempotencyKey,
}) {
    const ids = validateIds(guildId, userId);
    const normalizedId = String(itemId || '').trim().toLowerCase();
    const definition = getItemDefinition(normalizedId);

    if (!definition?.equipmentSlot || !Array.isArray(definition.upgradePlan) || !definition.upgradePlan.length) {
        throw createError('Item cannot be upgraded', ErrorTypes.USER_INPUT,
            'Choose an owned equipment item with an available upgrade path.');
    }
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.length || idempotencyKey.length > 128) {
        throw createError('Invalid upgrade request', ErrorTypes.VALIDATION,
            'This upgrade request could not be validated.');
    }

    await ensureEconomyAccount(client, ids.guildId, ids.userId);
    await getInventory(client, ids.guildId, ids.userId);
    const dbClient = await getPool(client).connect();

    try {
        await dbClient.query('BEGIN');
        const accountResult = await dbClient.query(
            `SELECT pouch_balance, bank_balance
             FROM ${ACCOUNTS}
             WHERE guild_id = $1 AND user_id = $2
             FOR UPDATE`,
            [ids.guildId, ids.userId]
        );
        if (!accountResult.rows.length) {
            throw createError('Economy account not found', ErrorTypes.DATABASE,
                'Your Crystal account could not be loaded.');
        }

        const duplicate = await dbClient.query(
            `SELECT id, amount FROM ${LEDGER}
             WHERE guild_id = $1 AND idempotency_key = $2
             LIMIT 1`,
            [ids.guildId, idempotencyKey]
        );
        const records = await getInventoryDetailsForUpdate(dbClient, ids.guildId, ids.userId);
        const equipment = records[normalizedId];

        if (duplicate.rows.length) {
            const levelNow = Math.max(0, Number(equipment?.itemState?.upgradeLevel) || 0);
            const completedLevel = Math.max(0, levelNow - 1);
            const priorUpgrade = definition.upgradePlan[completedLevel] || null;
            await dbClient.query('COMMIT');
            return {
                duplicate: true,
                transactionId: duplicate.rows[0].id,
                amount: Number(duplicate.rows[0].amount),
                cost: Number(duplicate.rows[0].amount),
                oldLevel: completedLevel,
                newLevel: levelNow,
                bonus: Number(priorUpgrade?.bonus) || 0,
                materials: priorUpgrade?.materials || [],
                pouchBalance: Number(accountResult.rows[0].pouch_balance),
                bankBalance: Number(accountResult.rows[0].bank_balance),
                itemState: equipment?.itemState || null,
            };
        }

        if (!equipment || equipment.quantity < 1) {
            throw createError('Equipment not owned', ErrorTypes.USER_INPUT,
                `You do not own ${definition.name}.`);
        }

        const currentLevel = Math.max(0, Number(equipment.itemState?.upgradeLevel) || 0);
        const nextUpgrade = definition.upgradePlan[currentLevel];
        if (!nextUpgrade) {
            throw createError('Maximum upgrade reached', ErrorTypes.USER_INPUT,
                `${definition.name} is already at its maximum upgrade level.`);
        }

        const cost = Number(nextUpgrade.crystalCost);
        const bonus = Number(nextUpgrade.bonus);
        if (!Number.isSafeInteger(cost) || cost <= 0) {
            throw createError('Invalid upgrade cost', ErrorTypes.CONFIGURATION,
                'This equipment has an invalid upgrade cost.');
        }
        if (!Number.isFinite(bonus) || bonus < 0 || bonus > 0.2 || !Array.isArray(nextUpgrade.materials || [])) {
            throw createError('Invalid upgrade definition', ErrorTypes.CONFIGURATION,
                'This equipment upgrade has invalid bonus or material requirements.');
        }

        const pouchBefore = Number(accountResult.rows[0].pouch_balance);
        if (!Number.isSafeInteger(pouchBefore) || pouchBefore < cost) {
            throw createError('Insufficient Crystals', ErrorTypes.USER_INPUT,
                `You need ${cost.toLocaleString()} Crystals for this upgrade.`);
        }

        const materialChanges = [];
        for (const material of nextUpgrade.materials || []) {
            const materialId = String(material.itemId || '').toLowerCase();
            const required = Number(material.quantity);
            const owned = Number(records[materialId]?.quantity) || 0;
            if (!Number.isSafeInteger(required) || required <= 0 || owned < required) {
                const materialDefinition = getItemDefinition(materialId);
                throw createError('Missing upgrade materials', ErrorTypes.USER_INPUT,
                    `You need ${required} ${materialDefinition?.name || materialId}; you currently have ${owned}.`);
            }
            materialChanges.push({ itemId: materialId, quantityDelta: -required });
        }

        const ledger = await dbClient.query(
            `INSERT INTO ${LEDGER}
                (guild_id, user_id, transaction_type, amount, balance_type,
                 description, idempotency_key)
             VALUES ($1, $2, 'equipment_upgrade', $3, 'pouch', $4, $5)
             ON CONFLICT (guild_id, idempotency_key)
             WHERE idempotency_key IS NOT NULL
             DO NOTHING
             RETURNING id`,
            [
                ids.guildId,
                ids.userId,
                cost,
                `Equipment upgrade: ${definition.name} ${currentLevel} -> ${currentLevel + 1}; materials: ${(nextUpgrade.materials || []).map((m) => `${m.itemId} x${m.quantity}`).join(', ') || 'none'}`,
                idempotencyKey,
            ]
        );
        if (!ledger.rows.length) {
            throw createError('Duplicate upgrade request', ErrorTypes.VALIDATION,
                'This upgrade request was already processed.');
        }

        const accountUpdate = await dbClient.query(
            `UPDATE ${ACCOUNTS}
             SET pouch_balance = pouch_balance - $3,
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2 AND pouch_balance >= $3
             RETURNING pouch_balance, bank_balance`,
            [ids.guildId, ids.userId, cost]
        );
        if (!accountUpdate.rows.length) {
            throw createError('Insufficient Crystals', ErrorTypes.USER_INPUT,
                'Your pouch balance changed before this upgrade could be completed.');
        }

        if (materialChanges.length) {
            await applyInventoryChangesInTransaction(
                dbClient,
                ids.guildId,
                ids.userId,
                materialChanges
            );
        }

        const nextLevel = currentLevel + 1;
        const stateResult = await dbClient.query(
            `UPDATE ${INVENTORY}
             SET item_state = jsonb_set(
                    COALESCE(item_state, '{}'::jsonb),
                    '{upgradeLevel}',
                    to_jsonb($4::integer),
                    true
                 ),
                 updated_at = CURRENT_TIMESTAMP
             WHERE guild_id = $1 AND user_id = $2 AND item_id = $3
             RETURNING item_state`,
            [ids.guildId, ids.userId, normalizedId, nextLevel]
        );

        await recordProgressEventInTransaction(dbClient, ids.guildId, ids.userId, 'equipment_upgrade', { currencySpent: cost });

        await dbClient.query('COMMIT');
        return {
            duplicate: false,
            transactionId: ledger.rows[0].id,
            item: definition,
            oldLevel: currentLevel,
            newLevel: nextLevel,
            cost,
            materials: nextUpgrade.materials || [],
            bonus,
            pouchBalance: Number(accountUpdate.rows[0].pouch_balance),
            bankBalance: Number(accountUpdate.rows[0].bank_balance),
            itemState: stateResult.rows[0]?.item_state || {},
        };
    } catch (error) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        dbClient.release();
    }
}

export default { getEquipmentUpgradeQuote, upgradeEquipment };
