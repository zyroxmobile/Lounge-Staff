import { shopItems } from '../shop/items.js';

const EQUIPMENT_SLOT_BY_ITEM_ID = {
    pickaxe: 'mining',
    diamond_pickaxe: 'mining',
    laptop: 'work',
    fishing_rod: 'fishing',
    shovel: 'digging',
    broom: 'cleaning',
    vacuum: 'cleaning',
    tracking_kit: 'hunting',
};

const TYPE_CATEGORY = {
    tool: 'equipment',
    consumable: 'consumables',
    material: 'materials',
    upgrade: 'special',
    role: 'special',
};

function rarityFromPrice(price) {
    if (price >= 40000) return 'epic';
    if (price >= 15000) return 'rare';
    if (price >= 5000) return 'uncommon';
    return 'common';
}

const shopDefinitions = shopItems.map((item) => ({
    id: item.id,
    name: item.name,
    emoji: item.emoji || '🎒',
    description: item.description,
    category: TYPE_CATEGORY[item.type] || 'special',
    shopCategory: item.shopCategory || TYPE_CATEGORY[item.type] || 'special',
    rarity: rarityFromPrice(item.price),
    type: item.type,
    baseValue: Number.isSafeInteger(item.baseValue) ? item.baseValue : null,
    sellable: item.sellable === true && Number.isSafeInteger(item.baseValue),
    stackable: item.type === 'consumable' || item.type === 'material' || item.id === 'bank_note',
    maxQuantity: item.maxQuantity ?? (item.id === 'bank_note' ? 99 : null),
    effect: item.effect || null,
    durability: item.durability ?? null,
    equipmentSlot: EQUIPMENT_SLOT_BY_ITEM_ID[item.id] || null,
    // Laptop remains a fixed 50% work tool; upgrades are reserved for activity tools.
    upgradePlan: item.id === 'laptop' ? [] : (item.upgradePlan || []),
    shopPrice: item.price,
    tradeable: item.type !== 'role',
    bound: item.type === 'role',
    consumable: item.type === 'consumable',
    usable: item.type === 'consumable',
    source: 'shop',
}));

const activityDefinitions = [
    { id: 'fish_bass', name: 'Bass', emoji: '🐟', description: 'A common freshwater fish.', category: 'collectibles', rarity: 'common', type: 'fish', baseValue: 120, sellable: true, sellBonusRate: 0, stackable: true },
    { id: 'fish_salmon', name: 'Salmon', emoji: '🐟', description: 'A fresh salmon caught during a fishing trip.', category: 'collectibles', rarity: 'common', type: 'fish', baseValue: 220, sellable: true, sellBonusRate: 0, stackable: true },
    { id: 'fish_trout', name: 'Trout', emoji: '🐟', description: 'A quick freshwater catch.', category: 'collectibles', rarity: 'common', type: 'fish', baseValue: 160, sellable: true, sellBonusRate: 0, stackable: true },
    { id: 'fish_tuna', name: 'Tuna', emoji: '🐠', description: 'A heavier open-water catch.', category: 'collectibles', rarity: 'uncommon', type: 'fish', baseValue: 450, sellable: true, sellBonusRate: 0.03, stackable: true },
    { id: 'fish_swordfish', name: 'Swordfish', emoji: '🐠', description: 'A rare open-water catch.', category: 'collectibles', rarity: 'uncommon', type: 'fish', baseValue: 700, sellable: true, sellBonusRate: 0.03, stackable: true },
    { id: 'fish_octopus', name: 'Octopus', emoji: '🐙', description: 'An unusual catch with a valuable base market value.', category: 'collectibles', rarity: 'rare', type: 'fish', baseValue: 1100, sellable: true, sellBonusRate: 0.06, stackable: true },
    { id: 'fish_lobster', name: 'Lobster', emoji: '🦞', description: 'A rare shellfish from deeper water.', category: 'collectibles', rarity: 'rare', type: 'fish', baseValue: 1500, sellable: true, sellBonusRate: 0.06, stackable: true },
    { id: 'fish_shark', name: 'Shark', emoji: '🦈', description: 'A very rare fishing discovery.', category: 'collectibles', rarity: 'epic', type: 'fish', baseValue: 3000, sellable: true, sellBonusRate: 0.1, stackable: true },
    { id: 'fish_whale', name: 'Whale', emoji: '🐋', description: 'An extraordinary fishing discovery.', category: 'collectibles', rarity: 'legendary', type: 'fish', baseValue: 6500, sellable: true, sellBonusRate: 0.12, stackable: true },

    { id: 'mossy_seed', name: 'Mossy Seed', emoji: '🌱', description: 'A hardy seed found in damp places; useful for practical recipes.', category: 'materials', rarity: 'common', type: 'material', baseValue: 80, sellable: true, sellBonusRate: 0, stackable: true },
    { id: 'stone_fragment', name: 'Stone Fragment', emoji: '🪨', description: 'A solid fragment recovered during digging.', category: 'materials', rarity: 'common', type: 'material', baseValue: 100, sellable: true, sellBonusRate: 0, stackable: true },
    { id: 'raw_quartz', name: 'Raw Quartz', emoji: '💠', description: 'Unrefined quartz with a useful base market value.', category: 'materials', rarity: 'uncommon', type: 'material', baseValue: 300, sellable: true, sellBonusRate: 0.03, stackable: true },
    { id: 'fossil_fragment', name: 'Fossil Fragment', emoji: '🦴', description: 'A preserved fragment uncovered underground.', category: 'collectibles', rarity: 'rare', type: 'collectible', baseValue: 650, sellable: true, sellBonusRate: 0.06, stackable: true },
    { id: 'old_coin', name: 'Old Lounge Coin', emoji: '🪙', description: 'A collectible coin from an earlier era of the lounge.', category: 'collectibles', rarity: 'uncommon', type: 'collectible', baseValue: 400, sellable: true, sellBonusRate: 0.03, stackable: true },
    { id: 'lost_badge', name: 'Lost Event Badge', emoji: '🎟️', description: 'A forgotten event badge discovered around the server grounds.', category: 'collectibles', rarity: 'rare', type: 'collectible', baseValue: 900, sellable: true, sellBonusRate: 0.06, stackable: true },
    { id: 'polished_shard', name: 'Polished Crystal Shard', emoji: '💎', description: 'A bright shard recovered from a hidden cache.', category: 'materials', rarity: 'rare', type: 'material', baseValue: 750, sellable: true, sellBonusRate: 0.06, stackable: true },
    { id: 'ancient_token', name: 'Ancient Lounge Token', emoji: '🏅', description: 'A scarce token linked to the lounge’s history.', category: 'collectibles', rarity: 'epic', type: 'collectible', baseValue: 1800, sellable: true, sellBonusRate: 0.1, stackable: true },
    { id: 'feather_bundle', name: 'Feather Bundle', emoji: '🪶', description: 'A bundle of naturally shed feathers collected during a wildlife observation.', category: 'materials', rarity: 'common', type: 'material', baseValue: 180, sellable: true, sellBonusRate: 0, stackable: true },
    { id: 'wildlife_notes', name: 'Wildlife Field Notes', emoji: '📓', description: 'A record of tracks, habitats and harmless wildlife observations.', category: 'collectibles', rarity: 'uncommon', type: 'collectible', baseValue: 520, sellable: true, sellBonusRate: 0.03, stackable: true },
    { id: 'moonlit_feather', name: 'Moonlit Feather', emoji: '🌙', description: 'An uncommon feather found near a quiet nighttime habitat.', category: 'collectibles', rarity: 'rare', type: 'collectible', baseValue: 950, sellable: true, sellBonusRate: 0.06, stackable: true },
    { id: 'cleaning_cloth', name: 'Polishing Cloth', emoji: '🧽', description: 'A useful cloth for maintaining cleaning tools.', category: 'materials', rarity: 'common', type: 'material', baseValue: 100, sellable: true, sellBonusRate: 0, stackable: true },
    { id: 'forgotten_receipt', name: 'Forgotten Receipt', emoji: '🧾', description: 'A small record from an old lounge purchase.', category: 'collectibles', rarity: 'uncommon', type: 'collectible', baseValue: 350, sellable: true, sellBonusRate: 0.03, stackable: true },
];

const allItems = [...shopDefinitions, ...activityDefinitions];
const byId = new Map();
const ALLOWED_CATEGORIES = new Set(['equipment', 'collectibles', 'consumables', 'materials', 'cosmetics', 'special']);

for (const item of allItems) {
    if (!item.id || !/^[a-z0-9_-]{1,64}$/.test(item.id)) throw new Error(`Invalid Lounge Staff item ID: ${String(item.id)}`);
    if (byId.has(item.id)) throw new Error(`Duplicate Lounge Staff item ID: ${item.id}`);
    if (!item.name || !item.description) throw new Error(`Item ${item.id} is missing its name or description.`);
    if (!ALLOWED_CATEGORIES.has(item.category)) throw new Error(`Item ${item.id} has unsupported category ${item.category}.`);
    const definition = {
        stackable: true,
        maxQuantity: null,
        sellable: false,
        baseValue: null,
        sellBonusRate: 0,
        durability: null,
        equipmentSlot: null,
        upgradePlan: [],
        effect: null,
        tradeable: true,
        bound: false,
        consumable: false,
        usable: false,
        itemStateSchema: {},
        ...item,
    };
    if (definition.equipmentSlot && (!Number.isSafeInteger(definition.durability) || definition.durability <= 0)) {
        throw new Error(`Equippable item ${item.id} must have positive durability.`);
    }
    if (!definition.stackable && definition.maxQuantity !== null && definition.maxQuantity > 1) {
        throw new Error(`Non-stackable item ${item.id} cannot have maxQuantity greater than one.`);
    }
    if (definition.sellable && (!Number.isSafeInteger(definition.baseValue) || definition.baseValue <= 0)) {
        throw new Error(`Sellable item ${item.id} must have a positive baseValue.`);
    }
    if (definition.sellBonusRate < 0 || definition.sellBonusRate > 0.2) {
        throw new Error(`Item ${item.id} has an invalid sale bonus rate.`);
    }
    if (!Array.isArray(definition.upgradePlan) || definition.upgradePlan.length > 5) {
        throw new Error(`Item ${item.id} has an invalid or oversized upgrade plan.`);
    }
    for (const [tierIndex, step] of definition.upgradePlan.entries()) {
        if (!Number.isSafeInteger(step?.crystalCost) || step.crystalCost <= 0) {
            throw new Error(`Item ${item.id} upgrade tier ${tierIndex + 1} has an invalid Crystal cost.`);
        }
        if (!Number.isFinite(Number(step?.bonus)) || Number(step.bonus) < 0 || Number(step.bonus) > 0.2) {
            throw new Error(`Item ${item.id} upgrade tier ${tierIndex + 1} has an invalid bonus.`);
        }
        if (!Array.isArray(step.materials || []) || (step.materials || []).length > 10) {
            throw new Error(`Item ${item.id} upgrade tier ${tierIndex + 1} has an invalid materials list.`);
        }
        for (const material of step.materials || []) {
            if (!/^[a-z0-9_-]{1,64}$/.test(String(material?.itemId || '')) ||
                !Number.isSafeInteger(material?.quantity) || material.quantity <= 0) {
                throw new Error(`Item ${item.id} upgrade tier ${tierIndex + 1} has an invalid material requirement.`);
            }
        }
    }
    byId.set(item.id, Object.freeze(definition));
}

for (const item of byId.values()) {
    for (const [tierIndex, step] of item.upgradePlan.entries()) {
        for (const material of step.materials || []) {
            if (!byId.has(material.itemId)) {
                throw new Error(`Item ${item.id} upgrade tier ${tierIndex + 1} references unknown material ${material.itemId}.`);
            }
        }
    }
}

export const itemCatalog = Object.freeze([...byId.values()]);

export function getItemDefinition(itemId) {
    if (typeof itemId !== 'string') return null;
    return byId.get(itemId.trim().toLowerCase()) || null;
}

export function getItemDefinitionsByCategory(category) {
    return itemCatalog.filter((item) => item.category === category);
}

/** Sum the diminishing bonus values from the first N completed upgrade tiers. */
export function getCumulativeUpgradeBonus(itemId, upgradeLevel = 0) {
    const item = getItemDefinition(itemId);
    const level = Math.max(0, Math.min(
        Number.isSafeInteger(Number(upgradeLevel)) ? Number(upgradeLevel) : 0,
        item?.upgradePlan?.length || 0
    ));
    if (!item || level <= 0) return 0;
    return item.upgradePlan.slice(0, level).reduce((total, step) => {
        const bonus = Number(step?.bonus);
        return total + (Number.isFinite(bonus) && bonus > 0 ? bonus : 0);
    }, 0);
}

export function getItemAutocompleteChoices(query = '', ownedItemIds = null) {
    const normalizedQuery = String(query).toLowerCase().trim();
    const owned = ownedItemIds ? new Set(ownedItemIds) : null;
    return itemCatalog
        .filter((item) => !owned || owned.has(item.id))
        .filter((item) => item.name.toLowerCase().includes(normalizedQuery) || item.id.includes(normalizedQuery))
        .slice(0, 25)
        .map((item) => ({ name: `${item.emoji} ${item.name} (${item.rarity})`.slice(0, 100), value: item.id }));
}

export function getSellableItemAutocompleteChoices(query = '', ownedInventory = {}) {
    const normalizedQuery = String(query).toLowerCase().trim();
    return itemCatalog
        .filter((item) => item.sellable && Number(ownedInventory[item.id]) > 0)
        .filter((item) => item.name.toLowerCase().includes(normalizedQuery) || item.id.includes(normalizedQuery))
        .slice(0, 25)
        .map((item) => ({ name: `${item.emoji} ${item.name} ×${Number(ownedInventory[item.id])}`.slice(0, 100), value: item.id }));
}

export function getRarityColor(rarity) {
    return ({ common: '#95A5A6', uncommon: '#2ECC71', rare: '#3498DB', epic: '#9B59B6', legendary: '#F1C40F', mythic: '#E74C3C' })[rarity] || '#95A5A6';
}

export default itemCatalog;
