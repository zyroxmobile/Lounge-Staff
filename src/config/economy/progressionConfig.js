/** Economy Level is independent from Server Level and has no daily decay. */
export const ECONOMY_LEVEL_TITLES = Object.freeze([
    'Prospector', 'Wayfinder', 'Tradesperson', 'Established Earner', 'Pathfinder',
    'Entrepreneur', 'Luminary', 'Strategist', 'Industrialist', 'Pioneer',
    'Magnate', 'Architect', 'Sovereign', 'Grandmaster', 'Ecosystem Legend',
]);

export function getEconomyXpForNextLevel(level) {
    const current = Math.max(1, Math.floor(Number(level) || 1));
    if (current >= 15) return 0;
    return Math.floor(350 * Math.pow(1.55, current - 1) + 150 * current);
}

export const LEVEL_GATE_OBJECTIVES = Object.freeze({
    4: ['first_purchase', 'first_sale'],
    7: ['explorer_five', 'work_three'],
    10: ['first_upgrade', 'work_ten'],
    13: ['net_worth_250k', 'work_twenty_five'],
});

export const ECONOMY_OBJECTIVES = Object.freeze([
    { id: 'first_purchase', title: 'First Purchase', description: 'Buy your first product from the Lounge Shop.', metric: 'purchases', target: 1, rewardXp: 100, unlockLevel: 1 },
    { id: 'first_sale', title: 'First Sale', description: 'Sell an eligible item for Crystals.', metric: 'sales', target: 1, rewardXp: 100, unlockLevel: 1 },
    { id: 'explorer_five', title: 'Curious Explorer', description: 'Complete five search activities.', metric: 'searches', target: 5, rewardXp: 180, unlockLevel: 2 },
    { id: 'tidy_five', title: 'Lounge Maintainer', description: 'Complete five tidy activities.', metric: 'tidies', target: 5, rewardXp: 160, unlockLevel: 2 },
    { id: 'dig_five', title: 'Groundbreaker', description: 'Complete five digging activities.', metric: 'digs', target: 5, rewardXp: 160, unlockLevel: 2 },
    { id: 'fish_five', title: 'Patient Angler', description: 'Complete five fishing trips.', metric: 'fishingTrips', target: 5, rewardXp: 160, unlockLevel: 3 },
    { id: 'hunt_three', title: 'Wildlife Observer', description: 'Complete three wildlife encounters.', metric: 'hunts', target: 3, rewardXp: 180, unlockLevel: 3 },
    { id: 'work_three', title: 'Reliable Colleague', description: 'Complete three employment shifts.', metric: 'workShifts', target: 3, rewardXp: 220, unlockLevel: 3 },
    { id: 'earn_100k', title: 'Six-Figure Lifetime Earnings', description: 'Earn 100,000 Crystals cumulatively.', metric: 'lifetimeEarned', target: 100000, rewardXp: 240, unlockLevel: 4 },
    { id: 'first_upgrade', title: 'Workshop Project', description: 'Upgrade one piece of eligible equipment.', metric: 'equipmentUpgrades', target: 1, rewardXp: 250, unlockLevel: 5 },
    { id: 'work_ten', title: 'Experienced Employee', description: 'Complete ten employment shifts.', metric: 'workShifts', target: 10, rewardXp: 350, unlockLevel: 5 },
    { id: 'scavenge_ten', title: 'Resource Collector', description: 'Complete ten quick gathering activities.', metric: 'scavenges', target: 10, rewardXp: 220, unlockLevel: 5 },
    { id: 'net_worth_250k', title: 'Quarter-Million Holdings', description: 'Reach a net worth of 250,000 Crystals.', metric: 'netWorthPeak', target: 250000, rewardXp: 400, unlockLevel: 7 },
    { id: 'work_twenty_five', title: 'Career Professional', description: 'Complete twenty-five employment shifts.', metric: 'workShifts', target: 25, rewardXp: 500, unlockLevel: 8 },
    { id: 'earn_1m', title: 'Million-Crystal Earner', description: 'Earn 1,000,000 Crystals cumulatively.', metric: 'lifetimeEarned', target: 1000000, rewardXp: 700, unlockLevel: 9 },
]);

/** Minimum Economy Level required for selected optional features. */
export const ECONOMY_FEATURE_UNLOCKS = Object.freeze({
    tidy: 2,
    dig: 2,
    fish: 3,
    hunt: 3,
    equipment_upgrade: 5,
});

/**
 * Optional Discord role mapping. Keep role IDs empty until the server's actual
 * economy role guide is confirmed; Economy titles remain available without roles.
 */
export const ECONOMY_TITLE_ROLE_IDS = Object.freeze({});

export const ACTION_ECONOMY_XP = Object.freeze({
    beg_reward: 5,
    beg_attempt: 2,
    daily_reward: 2,
    search_reward: 10,
    tidy_reward: 10,
    dig_reward: 10,
    hunt_observation: 12,
    fish_catch: 8,
    scavenge_reward: 6,
    item_sale: 5,
    shop_purchase: 5,
    equipment_upgrade: 12,
    work_shift: 25,
});

export default {
    ECONOMY_LEVEL_TITLES,
    getEconomyXpForNextLevel,
    LEVEL_GATE_OBJECTIVES,
    ECONOMY_OBJECTIVES,
    ACTION_ECONOMY_XP,
    ECONOMY_FEATURE_UNLOCKS,
    ECONOMY_TITLE_ROLE_IDS,
};
