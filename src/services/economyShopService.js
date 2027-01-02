import { shopItems, validatePurchase } from '../config/shop/items.js';
import { getItemDefinition } from '../config/economy/itemCatalog.js';
import { changeBalanceWithMetadata } from './economyTransactionService.js';
import { createError, ErrorTypes } from '../utils/errorHandler.js';

function validateQuantity(quantity) {
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) {
        throw createError('Invalid purchase quantity', ErrorTypes.VALIDATION,
            'Choose a quantity from 1 to 10.');
    }
}

export async function purchaseShopItem(client, {
    guildId,
    userId,
    itemId,
    quantity = 1,
    idempotencyKey,
}) {
    const normalizedId = String(itemId || '').trim().toLowerCase();
    const item = shopItems.find((entry) => entry.id === normalizedId);
    if (!item) throw createError('Shop product not found', ErrorTypes.USER_INPUT,
        'That product does not exist in the current Crystal Shop.');
    if (item.type === 'role') throw createError('Role purchases require role handler', ErrorTypes.USER_INPUT,
        'Use `/buy` for configured server role products.');
    validateQuantity(quantity);

    const totalCost = Number(item.price) * quantity;
    if (!Number.isSafeInteger(totalCost) || totalCost <= 0) {
        throw createError('Invalid shop total', ErrorTypes.CONFIGURATION,
            'This product has an invalid shop price.');
    }

    const definition = getItemDefinition(normalizedId);
    const metadataQuantity = item.type === 'material' ? Number(item.packQuantity) * quantity : quantity;
    const targetItemId = item.type === 'material' ? item.packItemId : item.id;
    if (['consumable', 'tool', 'material'].includes(item.type)) {
        const targetDefinition = getItemDefinition(targetItemId);
        if (!targetDefinition) {
            throw createError('Shop catalogue misconfigured', ErrorTypes.CONFIGURATION,
                `The inventory item for ${item.name} is not defined in the item catalogue.`);
        }
        if (!targetDefinition.stackable && metadataQuantity !== 1) {
            throw createError('Non-stackable product', ErrorTypes.USER_INPUT,
                `You can only purchase one ${item.name} at a time.`);
        }
    }

    const result = await changeBalanceWithMetadata(client, {
        guildId,
        userId,
        amount: null,
        balanceType: 'pouch',
        direction: 'remove',
        transactionType: 'shop_purchase',
        description: `Shop purchase: ${normalizedId} x${quantity}`,
        idempotencyKey,
        progressionEvent: 'shop_purchase',
        metadataUpdater: (current) => {
            const validation = validatePurchase(normalizedId, current);
            if (!validation.valid) {
                throw createError('Purchase not available', ErrorTypes.USER_INPUT, validation.reason);
            }
            const metadata = {
                ...current,
                inventory: { ...(current.inventory || {}) },
                upgrades: { ...(current.upgrades || {}) },
            };
            const existing = Number(metadata.inventory[targetItemId]) || 0;
            const maxQuantity = item.maxQuantity ?? definition?.maxQuantity ?? null;
            if (maxQuantity !== null && existing + metadataQuantity > maxQuantity) {
                throw createError('Inventory limit reached', ErrorTypes.USER_INPUT,
                    `You can hold at most ${maxQuantity} ${getItemDefinition(targetItemId)?.name || item.name}.`);
            }
            if (item.type === 'upgrade') {
                if (metadata.upgrades[normalizedId]) {
                    throw createError('Upgrade already owned', ErrorTypes.USER_INPUT,
                        `You already own ${item.name}.`);
                }
                metadata.upgrades[normalizedId] = true;
            } else {
                metadata.inventory[targetItemId] = existing + metadataQuantity;
            }
            const receipt = {
                itemId: normalizedId,
                inventoryItemId: targetItemId,
                quantity,
                inventoryQuantityAdded: item.type === 'material' ? metadataQuantity : quantity,
                totalCost,
                purchasedAt: Date.now(),
            };
            metadata.lastPurchaseReceipt = receipt;
            return {
                amount: totalCost,
                direction: 'remove',
                balanceType: 'pouch',
                metadata,
                result: receipt,
            };
        },
    });

    return {
        ...result,
        item,
        totalCost,
        quantity,
        balances: result.balances || null,
        duplicate: Boolean(result.duplicate),
    };
}

export default { purchaseShopItem };
