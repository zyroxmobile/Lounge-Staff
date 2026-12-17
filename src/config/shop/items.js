export const shopItems = [
    {
        id: 'extra_work',
        name: 'Overtime Shift Pass',
        price: 5000,
        description: 'Grants 1 bonus shift token to bypass `/work` cooldown and count toward shift progress.',
        type: 'consumable',
        maxQuantity: 10,
        effect: {
            type: 'command_boost',
            command: 'work',
            uses: 1
        }
    },
    {
        id: 'streak_shield',
        name: 'Streak Shield',
        price: 12000,
        description: 'Automatically protects your daily or job shift streak once if you miss your window.',
        type: 'consumable',
        maxQuantity: 5,
        effect: {
            type: 'streak_protection',
            uses: 1
        }
    },
    {
        id: 'bank_upgrade_1',
        name: 'Vault Expansion I',
        price: 15000,
        description: 'Multiplies your bank vault capacity by 1.5x for safer Crystal storage.',
        type: 'upgrade',
        maxLevel: 5,
        effect: {
            type: 'bank_capacity',
            multiplier: 1.5
        }
    },
    {
        id: 'bank_note',
        name: 'Crystal Ledger Bond',
        price: 25000,
        description: 'Adds +10,000 Crystal bank capacity per bond. Can be purchased multiple times.',
        type: 'tool',
        durability: null,
        effect: {
            type: 'bank_capacity',
            increase: 10000
        }
    },
    {
        id: 'personal_safe',
        name: 'Reinforced Crystal Safe',
        price: 30000,
        description: 'Protects your wallet/pouch Crystals from robbery attempts.',
        type: 'tool',
        durability: null,
        effect: {
            type: 'robbery_protection',
            protection: true
        }
    },
    {
        id: 'laptop',
        name: 'Ops Terminal Laptop',
        price: 15000,
        description: 'Boosts `/work` shift payouts by +50% and speeds up shift mastery.',
        type: 'tool',
        durability: 200,
        effect: {
            type: 'work_yield',
            multiplier: 1.5
        }
    },
    {
        id: 'pickaxe',
        name: 'Crystal Pickaxe',
        price: 7500,
        description: 'Boosts `/mine` Crystal extraction yield by +20%.',
        type: 'tool',
        durability: 100,
        effect: {
            type: 'mining_yield',
            multiplier: 1.2
        }
    },
    {
        id: 'diamond_pickaxe',
        name: 'Aether Pickaxe',
        price: 50000,
        description: 'High-tier pickaxe granting a 2.0x Crystal yield on `/mine`.',
        type: 'tool',
        durability: 100,
        effect: {
            type: 'mining_yield',
            multiplier: 2.0
        }
    },
    {
        id: 'fishing_rod',
        name: 'Tidecaster Rod',
        price: 5000,
        description: 'Equip for `/fish` sessions to reel in extra Crystals and catches.',
        type: 'tool',
        durability: 100,
        effect: {
            type: 'fishing_yield',
            multiplier: 1.0
        }
    },
    {
        id: 'lucky_clover',
        name: 'Lucky Clover',
        price: 10000,
        description: 'Boosts casino/gamble payout multiplier on your next wager (1 use).',
        type: 'consumable',
        maxQuantity: 10,
        effect: {
            type: 'gamble_boost',
            multiplier: 1.5,
            uses: 1
        }
    },
    {
        id: 'lucky_charm',
        name: 'Casino Lucky Charm',
        price: 10000,
        description: 'Adds a 1.3x luck boost across 3 casino/gamble rounds.',
        type: 'consumable',
        maxQuantity: 10,
        effect: {
            type: 'gamble_boost',
            multiplier: 1.3,
            uses: 3
        }
    },
    {
        id: 'premium_role',
        name: 'Lounge VIP Pass',
        price: 15000,
        description: 'Unlocks server VIP perks and grants a +10% bonus on daily Crystal claims.',
        type: 'role',
        roleId: null,
        effect: {
            type: 'daily_bonus',
            multiplier: 1.1
        }
    }
];

export function getItemById(itemId) {
    return shopItems.find(item => item.id === itemId);
}

export function getItemsByType(type) {
    return shopItems.filter(item => item.type === type);
}

export function getItemPrice(itemId) {
    const item = getItemById(itemId);
    return item ? item.price : 0;
}

export function validatePurchase(itemId, userData) {
    const item = getItemById(itemId);
    if (!item) {
        return { valid: false, reason: 'Item not found' };
    }

    const inventory = userData.inventory || {};
    const upgrades = userData.upgrades || {};

    if (item.type === 'consumable' && item.maxQuantity) {
        const currentQuantity = inventory[itemId] || 0;
        if (currentQuantity >= item.maxQuantity) {
            return {
                valid: false,
                reason: `You can only hold up to ${item.maxQuantity} ${item.name}s.`
            };
        }
    }

    if (item.type === 'upgrade' && item.maxLevel) {
        if (upgrades[itemId]) {
            return {
                valid: false,
                reason: `You have already unlocked ${item.name}.`
            };
        }
    }

    if (item.type === 'tool') {
        const currentQuantity = inventory[itemId] || 0;
        if (itemId !== 'bank_note' && currentQuantity > 0) {
            return {
                valid: false,
                reason: `You already own a ${item.name}.`
            };
        }
    }

    if (item.type === 'role' && item.roleId) {
        if (userData.roles?.includes(item.roleId)) {
            return {
                valid: false,
                reason: `You already have the ${item.name} role.`
            };
        }
    }

    return { valid: true };
}
