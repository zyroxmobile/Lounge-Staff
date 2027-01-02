import { shopItems } from '../shop/items.js';

const EQUIPMENT_SLOT_BY_ITEM_ID = {
    pickaxe: 'mining',
    diamond_pickaxe: 'mining',
    laptop: 'work',
    fishing_rod: 'fishing',
};

const SHOP_CATEGORY_BY_TYPE = {
    tool: 'equipment',
    consumable: 'consumables',
    upgrade: 'equipment',
    role: 'special',
};

function shopRarity(price) {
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
    category: SHOP_CATEGORY_BY_TYPE[item.type] || 'special',
    rarity: shopRarity(item.price),
    type: item.type,
    // Shop resale values are deliberately left unset until Phase 5 defines
    // and balances the selling economy.
    baseValue: Number.isSafeInteger(item.sellValue) ? item.sellValue : null,
    sellable: item.sellable === true && Number.isSafeInteger(item.sellValue),
    stackable: item.type === 'consumable' || item.id === 'bank_note',
    maxQuantity: item.maxQuantity || (item.id === 'bank_note' ? 99 : null),
    effect: item.id === 'fishing_rod'
        ? { ...(item.effect || {}), catchChanceBonus: 0.1 }
        : (item.effect || null),
    durability: item.durability ?? null,
    equipmentSlot: EQUIPMENT_SLOT_BY_ITEM_ID[item.id] || null,
    shopPrice: item.price,
    source: 'shop',
}));

const activityDefinitions = [
    {
        id: 'fish_bass',
        name: 'Bass',
        emoji: '🐟',
        description: 'A common freshwater fish. Keep it, collect it, or sell it when selling is available.',
        category: 'collectibles',
        rarity: 'common',
        type: 'fish',
        baseValue: 120,
        sellable: true,
        stackable: true,
    },
    {
        id: 'fish_salmon',
        name: 'Salmon',
        emoji: '🐟',
        description: 'A fresh salmon caught during a fishing trip.',
        category: 'collectibles',
        rarity: 'common',
        type: 'fish',
        baseValue: 220,
        sellable: true,
        stackable: true,
    },
    {
        id: 'fish_trout',
        name: 'Trout',
        emoji: '🐟',
        description: 'A quick, common catch from the lounge waters.',
        category: 'collectibles',
        rarity: 'common',
        type: 'fish',
        baseValue: 160,
        sellable: true,
        stackable: true,
    },
    {
        id: 'fish_tuna',
        name: 'Tuna',
        emoji: '🐠',
        description: 'A heavier fish with a better base market value.',
        category: 'collectibles',
        rarity: 'uncommon',
        type: 'fish',
        baseValue: 450,
        sellable: true,
        stackable: true,
    },
    {
        id: 'fish_swordfish',
        name: 'Swordfish',
        emoji: '🐠',
        description: 'A rare open-water catch.',
        category: 'collectibles',
        rarity: 'uncommon',
        type: 'fish',
        baseValue: 700,
        sellable: true,
        stackable: true,
    },
    {
        id: 'fish_octopus',
        name: 'Octopus',
        emoji: '🐙',
        description: 'An unusual catch with a valuable base market value.',
        category: 'collectibles',
        rarity: 'rare',
        type: 'fish',
        baseValue: 1100,
        sellable: true,
        stackable: true,
    },
    {
        id: 'fish_lobster',
        name: 'Lobster',
        emoji: '🦞',
        description: 'A rare shellfish from the deeper water.',
        category: 'collectibles',
        rarity: 'rare',
        type: 'fish',
        baseValue: 1500,
        sellable: true,
        stackable: true,
    },
    {
        id: 'fish_shark',
        name: 'Shark',
        emoji: '🦈',
        description: 'A very rare catch. Handle this discovery carefully.',
        category: 'collectibles',
        rarity: 'epic',
        type: 'fish',
        baseValue: 3000,
        sellable: true,
        stackable: true,
    },
    {
        id: 'fish_whale',
        name: 'Whale',
        emoji: '🐋',
        description: 'An extraordinary fishing discovery.',
        category: 'collectibles',
        rarity: 'legendary',
        type: 'fish',
        baseValue: 6500,
        sellable: true,
        stackable: true,
    },

    // Exploration materials.
    {
        id: 'mossy_seed',
        name: 'Mossy Seed',
        emoji: '🌱',
        description: 'A hardy seed found in damp places. Useful for future practical recipes.',
        category: 'materials',
        rarity: 'common',
        type: 'material',
        baseValue: 80,
        sellable: true,
        stackable: true,
    },
    {
        id: 'stone_fragment',
        name: 'Stone Fragment',
        emoji: '🪨',
        description: 'A solid fragment recovered during digging.',
        category: 'materials',
        rarity: 'common',
        type: 'material',
        baseValue: 100,
        sellable: true,
        stackable: true,
    },
    {
        id: 'raw_quartz',
        name: 'Raw Quartz',
        emoji: '💠',
        description: 'Unrefined quartz with a useful base market value.',
        category: 'materials',
        rarity: 'uncommon',
        type: 'material',
        baseValue: 300,
        sellable: true,
        stackable: true,
    },
    {
        id: 'fossil_fragment',
        name: 'Fossil Fragment',
        emoji: '🦴',
        description: 'A preserved fragment uncovered underground.',
        category: 'collectibles',
        rarity: 'rare',
        type: 'collectible',
        baseValue: 650,
        sellable: true,
        stackable: true,
    },
    {
        id: 'old_coin',
        name: 'Old Lounge Coin',
        emoji: '🪙',
        description: 'A collectible coin from an earlier era of the lounge.',
        category: 'collectibles',
        rarity: 'uncommon',
        type: 'collectible',
        baseValue: 400,
        sellable: true,
        stackable: true,
    },
    {
        id: 'lost_badge',
        name: 'Lost Event Badge',
        emoji: '🎟️',
        description: 'A forgotten event badge discovered around the server grounds.',
        category: 'collectibles',
        rarity: 'rare',
        type: 'collectible',
        baseValue: 900,
        sellable: true,
        stackable: true,
    },
    {
        id: 'polished_shard',
        name: 'Polished Crystal Shard',
        emoji: '💎',
        description: 'A bright shard recovered from a hidden cache.',
        category: 'materials',
        rarity: 'rare',
        type: 'material',
        baseValue: 750,
        sellable: true,
        stackable: true,
    },
    {
        id: 'ancient_token',
        name: 'Ancient Lounge Token',
        emoji: '🏅',
        description: 'A scarce token linked to the lounge’s history.',
        category: 'collectibles',
        rarity: 'epic',
        type: 'collectible',
        baseValue: 1800,
        sellable: true,
        stackable: true,
    },
];

const allItems = [...shopDefinitions, ...activityDefinitions];
const byId = new Map();

for (const item of allItems) {
    if (!item.id || !/^[a-z0-9_-]{1,64}$/.test(item.id)) {
        throw new Error(`Invalid Lounge Staff item ID: ${String(item.id)}`);
    }
    if (byId.has(item.id)) {
        throw new Error(`Duplicate Lounge Staff item ID: ${item.id}`);
    }
    if (!item.name || !item.description) {
        throw new Error(`Item ${item.id} is missing its display name or description.`);
    }
    if (!['equipment', 'collectibles', 'consumables', 'materials', 'cosmetics', 'special'].includes(item.category)) {
        throw new Error(`Item ${item.id} has an unsupported category: ${item.category}`);
    }

    const definition = {
        ...item,
        tradeable: item.tradeable ?? item.type !== 'role',
        bound: item.bound ?? item.type === 'role',
        consumable: item.consumable ?? item.type === 'consumable',
        usable: item.usable ?? item.type === 'consumable',
        durability: item.durability ?? null,
        maxQuantity: item.maxQuantity ?? null,
        equipmentSlot: item.equipmentSlot ?? null,
        itemStateSchema: item.itemStateSchema ?? {},
    };

    if (definition.equipmentSlot && !['mining', 'fishing', 'work', 'cleaning', 'hunting'].includes(definition.equipmentSlot)) {
        throw new Error(`Item ${item.id} has an unsupported equipment slot.`);
    }
    if (definition.equipmentSlot && (!Number.isSafeInteger(definition.durability) || definition.durability <= 0)) {
        throw new Error(`Equippable item ${item.id} must define positive durability.`);
    }
    if (!definition.stackable && definition.maxQuantity !== null && definition.maxQuantity > 1) {
        throw new Error(`Non-stackable item ${item.id} cannot have maxQuantity greater than one.`);
    }
    byId.set(item.id, Object.freeze(definition));
}

export const itemCatalog = Object.freeze([...byId.values()]);

export function getItemDefinition(itemId) {
    if (typeof itemId !== 'string') return null;
    return byId.get(itemId.trim().toLowerCase()) || null;
}

export function getItemDefinitionsByCategory(category) {
    return itemCatalog.filter((item) => item.category === category);
}

export function getItemAutocompleteChoices(query = '', ownedItemIds = null) {
    const normalizedQuery = String(query).toLowerCase().trim();
    const owned = ownedItemIds ? new Set(ownedItemIds) : null;

    return itemCatalog
        .filter((item) => !owned || owned.has(item.id))
        .filter((item) =>
            item.name.toLowerCase().includes(normalizedQuery) ||
            item.id.includes(normalizedQuery)
        )
        .slice(0, 25)
        .map((item) => ({
            name: `${item.emoji} ${item.name} (${item.rarity})`.slice(0, 100),
            value: item.id,
        }));
}

export function getRarityColor(rarity) {
    return ({
        common: '#95A5A6',
        uncommon: '#2ECC71',
        rare: '#3498DB',
        epic: '#9B59B6',
        legendary: '#F1C40F',
        mythic: '#E74C3C',
    })[rarity] || '#95A5A6';
}

export default itemCatalog;
