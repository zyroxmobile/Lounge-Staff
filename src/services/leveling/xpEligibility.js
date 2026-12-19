import { ChannelType } from 'discord.js';

const DEFAULT_COOLDOWNS_MS = Object.freeze({
  message: 60_000,
  reaction: 30_000,
  voice: 60_000,
  command: 60_000,
});

export class XpEligibilityService {
  constructor({ cooldownStore, dedupeStore, logger } = {}) {
    this.cooldownStore = cooldownStore || new Map();
    this.dedupeStore = dedupeStore || new Map();
    this.logger = logger || console;
  }

  isDuplicateEvent(eventKey, ttlMs = 10_000) {
    if (!eventKey) return false;
    const now = Date.now();
    const expiresAt = this.dedupeStore.get(eventKey);
    if (expiresAt && expiresAt > now) return true;
    this.dedupeStore.set(eventKey, now + ttlMs);
    return false;
  }

  checkCooldown(key, cooldownMs, now = Date.now()) {
    if (!cooldownMs || cooldownMs <= 0) return { allowed: true, remainingMs: 0 };
    const lastAwarded = this.cooldownStore.get(key) || 0;
    const elapsed = now - lastAwarded;
    if (elapsed < cooldownMs) {
      return { allowed: false, remainingMs: cooldownMs - elapsed };
    }
    return { allowed: true, remainingMs: 0 };
  }

  markCooldown(key, now = Date.now()) {
    this.cooldownStore.set(key, now);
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
    eventKey = null,
    config = {},
    now = Date.now(),
  }) {
    const deny = (reason, meta = {}) => {
      this.logger.debug?.('[xpEligibility] denied', { source, guildId, userId, reason, ...meta });
      return { eligible: false, reason };
    };

    if (!config?.enabled) return deny('leveling_disabled');
    if (isBot) return deny('bot_user');

    if (eventKey && this.isDuplicateEvent(eventKey)) {
      return deny('duplicate_event');
    }

    const sourceFlags = config.sources || {};
    if (sourceFlags[source] === false) return deny(`source_${source}_disabled`);

    const ignoredRoles = new Set(config.ignoredRoles || config.ignoredRoleIds || []);
    if (memberRoleIds.some((id) => ignoredRoles.has(id))) {
      return deny('ignored_role');
    }

    if (channel) {
      const channelId = channel.id;
      const parentId = channel.parentId;
      const blacklisted = new Set(config.ignoredChannels || config.blacklistedChannels || []);
      const whitelisted = new Set(config.whitelistedChannels || []);

      if (blacklisted.has(channelId) || (parentId && blacklisted.has(parentId))) {
        return deny('blacklisted_channel');
      }

      if (config.channelMode === 'whitelist' && whitelisted.size > 0) {
        const allowed = whitelisted.has(channelId) || (parentId && whitelisted.has(parentId));
        if (!allowed) return deny('not_whitelisted_channel');
      }

      const isThread =
        channel.type === ChannelType.PublicThread ||
        channel.type === ChannelType.PrivateThread ||
        channel.type === ChannelType.AnnouncementThread;
      if (isThread && config.allowThreads === false) {
        return deny('threads_disabled');
      }
    }

    if (source === 'message') {
      const minLength = Math.max(0, Number(config.minMessageLength ?? 0) || 0);
      const trimmed = String(content || '').trim();
      if (trimmed.length < minLength) return deny('message_too_short');

      if (config.blockDuplicateMessages && trimmed && trimmed === String(lastContent || '').trim()) {
        return deny('duplicate_message');
      }
    }

    if (source === 'voice') {
      if (!voiceState || voiceState.selfMute || voiceState.selfDeaf || voiceState.serverMute || voiceState.serverDeaf) {
        return deny('voice_muted_or_deafened');
      }
      const minParticipants = Math.max(1, Number(config.voiceMinParticipants ?? 2) || 2);
      if (participantCount < minParticipants) return deny('voice_under_threshold');
    }

    const cooldownMs = Number(
      config.cooldowns?.[source] ?? (source === 'message' ? config.cooldownMs : undefined) ?? DEFAULT_COOLDOWNS_MS[source] ?? 60_000
    );
    const cdKey = `${source}:${guildId}:${userId}`;
    const cd = this.checkCooldown(cdKey, cooldownMs, now);
    if (!cd.allowed) {
      return deny('cooldown_active', { remainingMs: cd.remainingMs });
    }

    return { eligible: true, reason: 'ok', cooldownKey: cdKey };
  }
}
