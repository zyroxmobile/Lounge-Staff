import { computeAwardedXp } from './xpPipeline.js';
import { logger } from '../../utils/logger.js';

const RECENT_TOGGLES = new Map();
const TOGGLE_TTL_MS = 10 * 60 * 1000;

function markAndCheckToggle(guildId, messageId, userId, emojiId, nowMs = Date.now()) {
  const key = `${guildId}:${messageId}:${userId}:${emojiId}`;
  const expiresAt = RECENT_TOGGLES.get(key);
  if (expiresAt && expiresAt > nowMs) return true;
  RECENT_TOGGLES.set(key, nowMs + TOGGLE_TTL_MS);

  if (RECENT_TOGGLES.size > 5000) {
    for (const [k, exp] of RECENT_TOGGLES.entries()) {
      if (exp <= nowMs) RECENT_TOGGLES.delete(k);
    }
  }
  return false;
}

/**
 * Evaluates a messageReactionAdd event for XP.
 * Awards XP to the reactor (and optionally the message author if enabled).
 * Returns an array of { userId, xp, reason, boost } awards to persist via addXp().
 */
export function evaluateReactionXp({
  reaction,
  user,
  config = {},
  reactorRoleIds = [],
  authorRoleIds = [],
  nowMs = Date.now(),
}) {
  const awards = [];
  if (!config?.enabled || config?.sources?.reaction === false) return awards;
  if (!reaction?.message?.guild || !user || user.bot) return awards;

  const message = reaction.message;
  const guildId = message.guild.id;
  const authorId = message.author?.id || null;
  const emojiKey = reaction.emoji?.id || reaction.emoji?.name || 'unknown';

  // Block self-reactions
  if (authorId && authorId === user.id) {
    return awards;
  }

  // Block repeated toggle farming on the same message + emoji
  if (markAndCheckToggle(guildId, message.id, user.id, emojiKey, nowMs)) {
    return awards;
  }

  const baseRange = config.reactionXpRange || { min: 2, max: 6 };

  // 1. Optional XP for the member adding the reaction
  if (config.reactionAwardGiver !== false) {
    const giverRes = computeAwardedXp({
      source: 'reaction',
      guildId,
      userId: user.id,
      isBot: user.bot,
      channel: message.channel,
      memberRoleIds: reactorRoleIds,
      eventKey: `rx_give:${guildId}:${message.id}:${user.id}:${emojiKey}`,
      config,
      baseXpRange: baseRange,
      nowMs,
    });
    if (giverRes.allowed && giverRes.xp > 0) {
      awards.push({
        userId: user.id,
        role: 'giver',
        xp: giverRes.xp,
        boost: giverRes.boost,
      });
    }
  }

  // 2. Optional XP for the message author receiving the reaction
  if (config.reactionAwardReceiver && authorId && !message.author?.bot) {
    const receiverRes = computeAwardedXp({
      source: 'reaction',
      guildId,
      userId: authorId,
      isBot: false,
      channel: message.channel,
      memberRoleIds: authorRoleIds,
      eventKey: `rx_recv:${guildId}:${message.id}:${authorId}:${user.id}:${emojiKey}`,
      config,
      baseXpRange: baseRange,
      nowMs,
    });
    if (receiverRes.allowed && receiverRes.xp > 0) {
      awards.push({
        userId: authorId,
        role: 'receiver',
        xp: receiverRes.xp,
        boost: receiverRes.boost,
      });
    }
  }

  if (awards.length > 0) {
    logger.debug?.('[reactionXp] awards computed', {
      guildId,
      messageId: message.id,
      count: awards.length,
    });
  }

  return awards;
}
