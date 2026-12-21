import { computeAwardedXp } from './xpPipeline.js';
import { logger } from '../../utils/logger.js';

const RECENT_TOGGLES = new Map();
const TOGGLE_TTL_MS = 10 * 60 * 1000;

function markAndCheckToggle(
  guildId,
  messageId,
  userId,
  emojiId,
  nowMs = Date.now()
) {
  const key = `${guildId}:${messageId}:${userId}:${emojiId}`;
  const expiresAt = RECENT_TOGGLES.get(key);

  if (expiresAt && expiresAt > nowMs) return true;

  RECENT_TOGGLES.set(key, nowMs + TOGGLE_TTL_MS);

  if (RECENT_TOGGLES.size > 5000) {
    for (const [storedKey, expiry] of RECENT_TOGGLES.entries()) {
      if (expiry <= nowMs) RECENT_TOGGLES.delete(storedKey);
    }
  }

  return false;
}

export function evaluateReactionXp({
  reaction,
  user,
  config = {},
  reactorRoleIds = [],
  authorRoleIds = [],
  nowMs = Date.now(),
}) {
  const awards = [];

  if (!config?.enabled || config?.sources?.reaction === false) {
    return awards;
  }

  if (!reaction?.message?.guild || !user || user.bot) {
    return awards;
  }

  const message = reaction.message;
  const guildId = message.guild.id;
  const authorId = message.author?.id || null;

  const emojiKey =
    reaction.emoji?.id ||
    reaction.emoji?.name ||
    'unknown';

  if (authorId && authorId === user.id) return awards;

  if (
    markAndCheckToggle(
      guildId,
      message.id,
      user.id,
      emojiKey,
      nowMs
    )
  ) {
    return awards;
  }

  const baseRange =
    config.reactionXpRange || { min: 2, max: 6 };

  if (config.reactionAwardGiver !== false) {
    const eventKey =
      `rx_give:${guildId}:${message.id}:${user.id}:${emojiKey}`;

    const giverResult = computeAwardedXp({
      source: 'reaction',
      guildId,
      userId: user.id,
      isBot: user.bot,
      channel: message.channel,
      memberRoleIds: reactorRoleIds,
      eventKey,
      config,
      baseXpRange: baseRange,
      nowMs,
    });

    if (giverResult.allowed && giverResult.xp > 0) {
      awards.push({
        userId: user.id,
        role: 'giver',
        xp: giverResult.xp,
        boost: giverResult.boost,
        eventKey,
      });
    }
  }

  if (
    config.reactionAwardReceiver &&
    authorId &&
    !message.author?.bot
  ) {
    const eventKey =
      `rx_recv:${guildId}:${message.id}:${authorId}:${user.id}:${emojiKey}`;

    const receiverResult = computeAwardedXp({
      source: 'reaction',
      guildId,
      userId: authorId,
      isBot: false,
      channel: message.channel,
      memberRoleIds: authorRoleIds,
      eventKey,
      config,
      baseXpRange: baseRange,
      nowMs,
    });

    if (receiverResult.allowed && receiverResult.xp > 0) {
      awards.push({
        userId: authorId,
        role: 'receiver',
        xp: receiverResult.xp,
        boost: receiverResult.boost,
        eventKey,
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
