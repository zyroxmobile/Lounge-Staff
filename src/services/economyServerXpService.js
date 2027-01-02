import { addXp } from './leveling/xpSystem.js';
import { logger } from '../utils/logger.js';

/**
 * Awards a small amount of Server XP for a completed economy exploration action.
 * It deliberately uses the existing XP system with source='exploration'. The
 * leveling pipeline's separate source cooldown applies across exploration
 * commands, and these awards do not enter message/reaction/voice period totals.
 * Economy transactions must already be committed before calling this helper.
 */
export async function awardEconomyExplorationXp(
    client,
    guild,
    member,
    { eventKey, amount = 4 } = {}
) {
    const userId = String(member?.user?.id || member?.id || '');
    if (!guild?.id || !userId || typeof eventKey !== 'string' || !eventKey.length) {
        return { awarded: false, reason: 'missing_context', awardedXp: 0 };
    }
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 10) {
        return { awarded: false, reason: 'invalid_amount', awardedXp: 0 };
    }

    try {
        const result = await addXp(client, guild, member, amount, {
            source: 'exploration',
            eventKey,
            announce: false,
        });
        return {
            awarded: Boolean(result),
            reason: result ? 'awarded' : 'not_eligible',
            awardedXp: Number(result?.awardedXp) || 0,
        };
    } catch (error) {
        logger.warn('[ECONOMY] Exploration Server XP award failed after economy commit', {
            guildId: guild.id,
            userId,
            eventKey,
            error: error.message,
        });
        return { awarded: false, reason: 'xp_service_error', awardedXp: 0 };
    }
}

export default { awardEconomyExplorationXp };
