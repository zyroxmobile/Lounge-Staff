/**
 * Fictional in-bot employment catalogue.
 * These are game jobs only; they never grant Discord moderation permissions.
 */
export const EMPLOYMENT_SETTINGS = Object.freeze({
    shiftCooldownMs: 12 * 60 * 60 * 1000,
    weeklyTarget: 3,
    weeklyBonusTarget: 5,
    promotionAssessmentTarget: 7,
    weeklyBonusRate: 0.10,
    gracePeriodMs: 7 * 24 * 60 * 60 * 1000,
    serverXpPerShift: 20,
});

export const EMPLOYMENT_TIERS = Object.freeze([
    {
        tier: 1,
        title: 'Entry',
        jobs: [
            { id: 'courier', title: 'Courier', description: 'Deliver supplies and route documents around the Lounge.', salaryMin: 20000, salaryMax: 40000, minServerLevel: 0, minEconomyLevel: 1, requiredLifetimeShifts: 0 },
            { id: 'stock_assistant', title: 'Stock Assistant', description: 'Organize incoming stock and keep supply shelves in order.', salaryMin: 22000, salaryMax: 38000, minServerLevel: 0, minEconomyLevel: 1, requiredLifetimeShifts: 0 },
            { id: 'groundskeeper', title: 'Groundskeeper', description: 'Maintain the Lounge grounds and prepare shared spaces.', salaryMin: 24000, salaryMax: 40000, minServerLevel: 0, minEconomyLevel: 1, requiredLifetimeShifts: 0 },
        ],
    },
    {
        tier: 2,
        title: 'Amateur',
        jobs: [
            { id: 'shop_assistant', title: 'Shop Assistant', description: 'Support shop operations and customer requests.', salaryMin: 40000, salaryMax: 60000, minServerLevel: 5, minEconomyLevel: 3, requiredLifetimeShifts: 15 },
            { id: 'field_assistant', title: 'Field Assistant', description: 'Prepare equipment and document exploration supplies.', salaryMin: 42000, salaryMax: 58000, minServerLevel: 5, minEconomyLevel: 3, requiredLifetimeShifts: 15 },
            { id: 'junior_clerk', title: 'Junior Clerk', description: 'Maintain routine Lounge records and schedules.', salaryMin: 40000, salaryMax: 60000, minServerLevel: 5, minEconomyLevel: 3, requiredLifetimeShifts: 15 },
        ],
    },
    {
        tier: 3,
        title: 'Intermediate',
        jobs: [
            { id: 'workshop_operator', title: 'Workshop Operator', description: 'Coordinate equipment preparation and maintenance.', salaryMin: 70000, salaryMax: 90000, minServerLevel: 10, minEconomyLevel: 5, requiredLifetimeShifts: 35 },
            { id: 'route_coordinator', title: 'Route Coordinator', description: 'Plan delivery routes and coordinate activity supplies.', salaryMin: 72000, salaryMax: 88000, minServerLevel: 10, minEconomyLevel: 5, requiredLifetimeShifts: 35 },
            { id: 'senior_clerk', title: 'Senior Clerk', description: 'Manage records and support department planning.', salaryMin: 70000, salaryMax: 90000, minServerLevel: 10, minEconomyLevel: 5, requiredLifetimeShifts: 35 },
        ],
    },
    {
        tier: 4,
        title: 'Advanced',
        jobs: [
            { id: 'operations_manager', title: 'Operations Manager', description: 'Coordinate daily Lounge operations.', salaryMin: 90000, salaryMax: 120000, minServerLevel: 15, minEconomyLevel: 8, requiredLifetimeShifts: 70 },
            { id: 'specialist_technician', title: 'Specialist Technician', description: 'Maintain technical systems and equipment workflows.', salaryMin: 95000, salaryMax: 120000, minServerLevel: 15, minEconomyLevel: 8, requiredLifetimeShifts: 70 },
            { id: 'guild_coordinator', title: 'Guild Coordinator', description: 'Coordinate cross-team schedules and event logistics.', salaryMin: 90000, salaryMax: 115000, minServerLevel: 15, minEconomyLevel: 8, requiredLifetimeShifts: 70 },
        ],
    },
    {
        tier: 5,
        title: 'Master',
        jobs: [
            { id: 'director', title: 'Director', description: 'Oversee a major Lounge department.', salaryMin: 120000, salaryMax: 180000, minServerLevel: 20, minEconomyLevel: 11, requiredLifetimeShifts: 120 },
            { id: 'chief_coordinator', title: 'Chief Coordinator', description: 'Coordinate high-level operations and long-term plans.', salaryMin: 130000, salaryMax: 190000, minServerLevel: 20, minEconomyLevel: 11, requiredLifetimeShifts: 120 },
            { id: 'guild_executive', title: 'Guild Executive', description: 'Lead strategic projects for the Lounge ecosystem.', salaryMin: 140000, salaryMax: 200000, minServerLevel: 20, minEconomyLevel: 11, requiredLifetimeShifts: 120 },
        ],
    },
]);

export const ALL_JOBS = Object.freeze(
    EMPLOYMENT_TIERS.flatMap((tier) => tier.jobs.map((job) => ({ ...job, tier: tier.tier, tierTitle: tier.title })))
);

export function getJob(jobId) {
    return ALL_JOBS.find((job) => job.id === String(jobId || '').toLowerCase()) || null;
}

export function getJobsForTier(tier) {
    return ALL_JOBS.filter((job) => job.tier === Number(tier));
}

export default { EMPLOYMENT_SETTINGS, EMPLOYMENT_TIERS, ALL_JOBS, getJob, getJobsForTier };
