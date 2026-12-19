import { PermissionFlagsBits } from 'discord.js';
import { logger } from '../../utils/logger.js';

/**
 * Normalizes guild reward rules into a list of:
 * { level, roleId, stackable, removeLower, label }
 */
export function normalizeRewardRules(config = {}) {
  const rules = [];

  if (Array.isArray(config.roleRewardRules)) {
    for (const rule of config.roleRewardRules) {
      if (!rule?.roleId) continue;
      rules.push({
        level: Math.max(1, Number(rule.level) || 1),
        roleId: String(rule.roleId),
        stackable: rule.stackable !== false,
        removeLower: rule.removeLower === true,
        label: rule.label || null,
      });
    }
  }

  const legacyMap = config.roleRewards || config.levelRoles || {};
  for (const [lvlKey, value] of Object.entries(legacyMap)) {
    const level = Math.max(1, Number(lvlKey) || 1);
    const roleIds = Array.isArray(value) ? value : [value];
    for (const roleId of roleIds) {
      if (!roleId) continue;
      const idStr = String(roleId);
      const exists = rules.some((r) => r.level === level && r.roleId === idStr);
      if (!exists) {
        rules.push({
          level,
          roleId: idStr,
          stackable: config.stackRoleRewards !== false,
          removeLower: config.removePreviousRoleRewards === true,
          label: null,
        });
      }
    }
  }

  return rules.sort((a, b) => a.level - b.level);
}

/**
 * Syncs a member's progression roles for their current level.
 * Returns { assigned, removed, skipped, failures }.
 */
export async function syncLevelRoleRewards({
  guild,
  member,
  level,
  config = {},
  highestOnly = false,
}) {
  const result = {
    assigned: [],
    removed: [],
    skipped: [],
    failures: [],
  };

  if (!guild || !member) {
    result.failures.push({ reason: 'missing_guild_or_member' });
    return result;
  }

  const me = guild.members.me || (await guild.members.fetchMe().catch(() => null));
  if (!me?.permissions?.has(PermissionFlagsBits.ManageRoles)) {
    const err = { reason: 'missing_manage_roles_permission' };
    result.failures.push(err);
    logger.warn('[levelRoleSync] Missing ManageRoles permission', { guildId: guild.id });
    return result;
  }

  const currentLevel = Math.max(0, Number(level) || 0);
  const rules = normalizeRewardRules(config);
  const eligibleRules = rules.filter((r) => r.level <= currentLevel);

  if (eligibleRules.length === 0) {
    return result;
  }

  const maxEligibleLevel = Math.max(...eligibleRules.map((r) => r.level));
  const targetRules = highestOnly
    ? eligibleRules.filter((r) => r.level === maxEligibleLevel)
    : eligibleRules.filter((r) => r.stackable || r.level === maxEligibleLevel);

  const targetRoleIds = new Set(targetRules.map((r) => r.roleId));
  const allManagedRoleIds = new Set(rules.map((r) => r.roleId));

  // Assign eligible roles
  for (const rule of targetRules) {
    if (member.roles.cache.has(rule.roleId)) {
      result.skipped.push({ roleId: rule.roleId, level: rule.level, reason: 'already_has_role' });
      continue;
    }

    const role = guild.roles.cache.get(rule.roleId) || (await guild.roles.fetch(rule.roleId).catch(() => null));
    if (!role) {
      result.failures.push({ roleId: rule.roleId, level: rule.level, reason: 'role_not_found' });
      continue;
    }

    if (role.position >= me.roles.highest.position) {
      result.failures.push({ roleId: rule.roleId, level: rule.level, reason: 'role_hierarchy_block' });
      continue;
    }

    try {
      await member.roles.add(role, `Lounge Staff level ${currentLevel} reward sync`);
      result.assigned.push({ roleId: rule.roleId, level: rule.level });
    } catch (error) {
      result.failures.push({
        roleId: rule.roleId,
        level: rule.level,
        reason: 'add_failed',
        error: error?.message || String(error),
      });
    }
  }

  // Remove lower/non-stackable progression roles when requested or in highestOnly mode
  const shouldPruneLower = highestOnly || eligibleRules.some((r) => r.removeLower);
  if (shouldPruneLower) {
    for (const roleId of allManagedRoleIds) {
      if (targetRoleIds.has(roleId)) continue;
      if (!member.roles.cache.has(roleId)) continue;

      const role = guild.roles.cache.get(roleId) || (await guild.roles.fetch(roleId).catch(() => null));
      if (!role) continue;

      if (role.position >= me.roles.highest.position) {
        result.failures.push({ roleId, reason: 'remove_hierarchy_block' });
        continue;
      }

      try {
        await member.roles.remove(role, `Lounge Staff level ${currentLevel} reward prune`);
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
    logger.warn('[levelRoleSync] Completed with failures', {
      guildId: guild.id,
      userId: member.id,
      failures: result.failures,
    });
  }

  return result;
}
