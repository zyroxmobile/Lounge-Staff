import { PermissionFlagsBits } from 'discord.js';
import { logger } from '../../utils/logger.js';
import {
  getLevelingConfig,
  getGuildLevelEntries,
} from './leveling.js';

export function normalizeRewardRules(config = {}) {
  const rules = [];

  if (Array.isArray(config.roleRewardRules)) {
    for (const rule of config.roleRewardRules) {
      if (!rule?.roleId) continue;

      rules.push({
        level: Math.max(1, Number(rule.level) || 1),
        roleId: String(rule.roleId),
        stackable: rule.stackable !== false,
        removeLower:
          rule.removeLower === true ||
          rule.removePrevious === true,
        label: rule.label || null,
      });
    }
  }

  const legacyMap =
    config.roleRewards || config.levelRoles || {};

  for (const [levelKey, value] of Object.entries(legacyMap)) {
    const level = Math.max(1, Number(levelKey) || 1);
    const roleIds = Array.isArray(value) ? value : [value];

    for (const roleId of roleIds) {
      if (!roleId) continue;

      const id = String(roleId);

      const exists = rules.some(
        (rule) =>
          rule.level === level &&
          rule.roleId === id
      );

      if (!exists) {
        rules.push({
          level,
          roleId: id,
          stackable: config.stackRoleRewards !== false,
          removeLower:
            config.removePreviousRoleRewards === true,
          label: null,
        });
      }
    }
  }

  return rules.sort(
    (a, b) =>
      a.level - b.level ||
      a.roleId.localeCompare(b.roleId)
  );
}

export async function syncLevelRoleRewards({
  guild,
  member,
  level,
  config = {},
  highestOnly = true,
}) {
  const result = {
    assigned: [],
    removed: [],
    skipped: [],
    failures: [],
  };

  if (!guild || !member) {
    result.failures.push({
      reason: 'missing_guild_or_member',
    });

    return result;
  }

  const me =
    guild.members.me ||
    await guild.members.fetchMe().catch(() => null);

  if (
    !me?.permissions?.has(
      PermissionFlagsBits.ManageRoles
    )
  ) {
    result.failures.push({
      reason: 'missing_manage_roles_permission',
    });

    logger.warn(
      '[levelRoleSync] Missing ManageRoles permission',
      { guildId: guild.id }
    );

    return result;
  }

  const currentLevel = Math.max(
    0,
    Math.floor(Number(level) || 0)
  );

  const rules = normalizeRewardRules(config);

  const eligibleRules = rules.filter(
    (rule) => rule.level <= currentLevel
  );

  // No eligible reward is still a valid synchronization state.
  // This allows obsolete progression roles to be removed.
  const maxEligibleLevel = eligibleRules.length > 0
    ? Math.max(...eligibleRules.map((rule) => rule.level))
    : -1;

  const targetRules = highestOnly
    ? eligibleRules.filter(
        (rule) => rule.level === maxEligibleLevel
      ).slice(-1)
    : eligibleRules.filter(
        (rule) =>
          rule.stackable ||
          rule.level === maxEligibleLevel
      );

  const targetRoleIds = new Set(
    targetRules.map((rule) => rule.roleId)
  );

  const allManagedRoleIds = new Set(
    rules.map((rule) => rule.roleId)
  );

  // Assign missing eligible rewards.
  for (const rule of targetRules) {
    if (member.roles.cache.has(rule.roleId)) {
      result.skipped.push({
        roleId: rule.roleId,
        level: rule.level,
        reason: 'already_has_role',
      });

      continue;
    }

    const role =
      guild.roles.cache.get(rule.roleId) ||
      await guild.roles.fetch(rule.roleId).catch(() => null);

    if (!role) {
      result.failures.push({
        roleId: rule.roleId,
        level: rule.level,
        reason: 'role_not_found',
      });

      continue;
    }

    if (role.position >= me.roles.highest.position) {
      result.failures.push({
        roleId: rule.roleId,
        level: rule.level,
        reason: 'role_hierarchy_block',
      });

      continue;
    }

    try {
      await member.roles.add(
        role,
        `Lounge Staff level ${currentLevel} reward sync`
      );

      result.assigned.push({
        roleId: rule.roleId,
        level: rule.level,
      });
    } catch (error) {
      result.failures.push({
        roleId: rule.roleId,
        level: rule.level,
        reason: 'add_failed',
        error: error?.message || String(error),
      });
    }
  }

  // Remove obsolete managed roles when required.
  const shouldPruneLower =
    eligibleRules.length === 0 ||
    highestOnly ||
    eligibleRules.some((rule) => rule.removeLower);

  if (shouldPruneLower) {
    for (const roleId of allManagedRoleIds) {
      if (targetRoleIds.has(roleId)) continue;

      if (!member.roles.cache.has(roleId)) continue;

      const role =
        guild.roles.cache.get(roleId) ||
        await guild.roles.fetch(roleId).catch(() => null);

      if (!role) continue;

      if (role.position >= me.roles.highest.position) {
        result.failures.push({
          roleId,
          reason: 'remove_hierarchy_block',
        });

        continue;
      }

      try {
        await member.roles.remove(
          role,
          `Lounge Staff level ${currentLevel} reward prune`
        );

        result.removed.push({ roleId });
      } catch (error) {
        result.failures.push({
          roleId,
          reason: 'remove_failed',
          error: error?.message || String(error),
        });
      }
    }
  }

  if (result.failures.length > 0) {
    logger.warn(
      '[levelRoleSync] Completed with failures',
      {
        guildId: guild.id,
        userId: member.id,
        failures: result.failures,
      }
    );
  }

  return result;
}

export async function reconcileLevelRoles(client) {
  const summary = {
    scannedGuilds: 0,
    prunedRewardEntries: 0,
    rolesReAwarded: 0,
    errors: 0,
  };

  if (!client?.guilds?.cache) {
    logger.warn(
      '[levelRoleSync] Cannot reconcile level roles: client guild cache is unavailable'
    );

    summary.errors += 1;
    return summary;
  }

  for (const guild of client.guilds.cache.values()) {
    summary.scannedGuilds += 1;

    try {
      const config = await getLevelingConfig(
        client,
        guild.id
      );

      if (config?.enabled === false) continue;

      const rules = normalizeRewardRules(config);

      if (rules.length === 0) continue;

      const entries = await getGuildLevelEntries(
        client,
        guild.id
      );

      for (const entry of entries) {
        if (!entry?.userId) continue;

        try {
          const member =
            guild.members.cache.get(entry.userId) ||
            await guild.members.fetch(entry.userId);

          const result = await syncLevelRoleRewards({
            guild,
            member,
            level: entry.level,
            config,
          });

          summary.rolesReAwarded += result.assigned.length;
          summary.prunedRewardEntries += result.removed.length;
          summary.errors += result.failures.length;
        } catch (error) {
          // Members who have left the server are not reconciliation errors.
          if (error?.code !== 10007) {
            summary.errors += 1;

            logger.debug(
              '[levelRoleSync] Could not reconcile member roles',
              {
                guildId: guild.id,
                userId: entry.userId,
                error: error?.message || String(error),
              }
            );
          }
        }
      }
    } catch (error) {
      summary.errors += 1;

      logger.error(
        '[levelRoleSync] Guild reconciliation failed',
        {
          guildId: guild.id,
          error: error?.message || String(error),
        }
      );
    }
  }

  return summary;
}
