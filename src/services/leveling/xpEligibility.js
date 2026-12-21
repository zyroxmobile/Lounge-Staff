
import { ChannelType } from 'discord.js';

const DEFAULT_COOLDOWNS_MS = Object.freeze({
  message: 60_000,
  reaction: 30_000,
  voice: 60_000,
  command: 60_000,
  admin: 0,
});

function stringSet(values) {
  return new Set(
    (Array.isArray(values) ? values : []).map(String)
  );
}

export class XpEligibilityService {
  constructor({ cooldownStore, dedupeStore, logger } = {}) {
    this.cooldownStore = cooldownStore || new Map();
    this.dedupeStore = dedupeStore || new Map();
    this.messageStore = new Map();
    this.logger = logger || console;
  }

  isDuplicateEvent(
    eventKey,
    ttlMs = 10_000,
    now = Date.now()
  ) {
    if (!eventKey) return false;

    const expiresAt = this.dedupeStore.get(eventKey);

    if (expiresAt && expiresAt > now) return true;

    this.dedupeStore.set(eventKey, now + ttlMs);

    if (this.dedupeStore.size > 10_000) {
      for (const [key, expiry] of this.dedupeStore) {
        if (expiry <= now) {
          this.dedupeStore.delete(key);
        }
      }
    }

    return false;
  }

  checkCooldown(key, cooldownMs, now = Date.now()) {
    if (!Number.isFinite(cooldownMs) || cooldownMs <= 0) {
      return { allowed: true, remainingMs: 0 };
    }

    const lastAwarded = this.cooldownStore.get(key) || 0;
    const elapsed = now - lastAwarded;

    return elapsed < cooldownMs
      ? {
          allowed: false,
          remainingMs: cooldownMs - elapsed,
        }
      : {
          allowed: true,
          remainingMs: 0,
        };
  }

  markCooldown(key, now = Date.now()) {
    if (!key) return;

    this.cooldownStore.set(key, now);

    if (this.cooldownStore.size > 20_000) {
      const cutoff = now - 24 * 60 * 60 * 1000;

      for (const [storedKey, timestamp] of this.cooldownStore) {
        if (timestamp < cutoff) {
          this.cooldownStore.delete(storedKey);
        }
      }
    }
  }

  evaluate({
    source = 'message',
    guildId,
    userId,
    isBot = false,
    channel = null,
    memberRoleIds = [],
    content = '',
    lastContent = '',
    voiceState = null,
    participantCount = 0,
    config = {},
    now = Date.now(),
  }) {
    const deny = (reason, meta = {}) => {
      this.logger.debug?.('[xpEligibility] denied', {
        source,
        guildId,
        userId,
        reason,
        ...meta,
      });

      return {
        eligible: false,
        reason,
        ...meta,
      };
    };

    if (!config?.enabled) {
      return deny('leveling_disabled');
    }

    if (!guildId || !userId) {
      return deny('missing_identity');
    }

    if (isBot) {
      return deny('bot_user');
    }

    if (stringSet(config.blacklistedUsers).has(String(userId))) {
      return deny('blacklisted_user');
    }

    const sourceFlags = config.sources || {};

    if (sourceFlags[source] === false) {
      return deny(`source_${source}_disabled`);
    }

    if (
      source === 'reaction' &&
      config.reactionXp?.enabled === false
    ) {
      return deny('reaction_xp_disabled');
    }

    if (
      source === 'voice' &&
      config.voiceXp?.enabled === false
    ) {
      return deny('voice_xp_disabled');
    }

    if (
      source === 'command' &&
      config.commandXpEnabled !== true
    ) {
      return deny('command_xp_disabled');
    }

    const ignoredRoles = stringSet(
      config.ignoredRoles || config.ignoredRoleIds
    );

    if (
      memberRoleIds.some((id) =>
        ignoredRoles.has(String(id))
      )
    ) {
      return deny('ignored_role');
    }

    if (channel) {
      const channelId = String(channel.id || '');

      const parentId = channel.parentId
        ? String(channel.parentId)
        : null;

      const ignoredChannels = stringSet(
        config.ignoredChannels || config.blacklistedChannels
      );

      const whitelistedChannels = stringSet(
        config.whitelistedChannels
      );

      if (
        ignoredChannels.has(channelId) ||
        (parentId && ignoredChannels.has(parentId))
      ) {
        return deny('blacklisted_channel');
      }

      if (config.channelMode === 'whitelist') {
        const isAllowed =
          whitelistedChannels.has(channelId) ||
          (
            parentId &&
            whitelistedChannels.has(parentId)
          );

        if (!isAllowed) {
          return deny('not_whitelisted_channel');
        }
      }

      const isThread = [
        ChannelType.PublicThread,
        ChannelType.PrivateThread,
        ChannelType.AnnouncementThread,
      ].includes(channel.type);

      if (isThread && config.allowThreads === false) {
        return deny('threads_disabled');
      }

      if (
        channel.type === ChannelType.GuildForum &&
        config.allowForumPosts === false
      ) {
        return deny('forum_posts_disabled');
      }
    }

    if (source === 'message') {
      const trimmed = String(content || '').trim();

      const minLength = Math.max(
        0,
        Number(config.minMessageLength ?? 0) || 0
      );

      if (trimmed.length < minLength) {
        return deny('message_too_short');
      }

      if (config.blockDuplicateMessages && trimmed) {
        const messageKey = `${guildId}:${userId}`;

        const previous = this.messageStore.get(messageKey);

        const previousContent = String(
          lastContent || previous?.content || ''
        ).trim();

        const duplicateWindowMs = Math.max(
          5_000,
          Math.min(
            10 * 60_000,
            Number(config.duplicateMessageWindowMs) || 120_000
          )
        );

        if (
          previous &&
          trimmed === previousContent &&
          now - previous.at < duplicateWindowMs
        ) {
          return deny('duplicate_message');
        }
      }
    }

    if (source === 'voice') {
      if (
        !voiceState ||
        voiceState.selfMute ||
        voiceState.selfDeaf ||
        voiceState.serverMute ||
        voiceState.serverDeaf
      ) {
        return deny('voice_muted_or_deafened');
      }

      if (voiceState.afk === true) {
        return deny('voice_afk');
      }

      const minParticipants = Math.max(
        2,
        Number(config.voiceMinParticipants ?? 2) || 2
      );

      if (participantCount < minParticipants) {
        return deny('voice_under_threshold', {
          participantCount,
          minParticipants,
        });
      }
    }

    const cooldownConfig = config.cooldowns || {};
    const configuredMs = cooldownConfig[source];

    const legacyMessageMs =
      source === 'message' && config.xpCooldown !== undefined
        ? Number(config.xpCooldown) * 1000
        : undefined;

    const sourceLegacyMs =
      source === 'reaction' && config.reactionCooldown !== undefined
        ? Number(config.reactionCooldown) * 1000
        : source === 'voice' && config.voiceCooldown !== undefined
          ? Number(config.voiceCooldown) * 1000
          : undefined;

    const fallbackMs =
      DEFAULT_COOLDOWNS_MS[source] ?? 60_000;

    const cooldownMs = Math.max(
      0,
      Number(
        configuredMs ??
        legacyMessageMs ??
        sourceLegacyMs ??
        fallbackMs
      ) || 0
    );

    const cooldownKey = `${source}:${guildId}:${userId}`;

    const cooldown = this.checkCooldown(
      cooldownKey,
      cooldownMs,
      now
    );

    if (!cooldown.allowed) {
      return deny('cooldown_active', {
        remainingMs: cooldown.remainingMs,
        cooldownKey,
      });
    }

    // Remember the last eligible message only after all eligibility
    // and cooldown checks have passed.
    if (
      source === 'message' &&
      config.blockDuplicateMessages
    ) {
      const trimmed = String(content || '').trim();

      if (trimmed) {
        this.messageStore.set(
          `${guildId}:${userId}`,
          {
            content: trimmed,
            at: now,
          }
        );

        if (this.messageStore.size > 20_000) {
          const cutoff = now - 10 * 60_000;

          for (const [key, value] of this.messageStore) {
            if (value.at < cutoff) {
              this.messageStore.delete(key);
            }
          }
        }
      }
    }

    return {
      eligible: true,
      reason: 'ok',
      cooldownKey,
      cooldownMs,
    };
  }
}
