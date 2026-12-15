// xpSystem.js

import { EmbedBuilder } from 'discord.js';
import { logger } from '../../utils/logger.js';
import { getLevelingConfig, getXpForLevel, getUserLevelData, saveUserLevelData } from './leveling.js';
import { logEvent, EVENT_TYPES } from '../loggingService.js';
import { formatLogLine } from '../../utils/logging/logEmbeds.js';
import { Mutex } from '../../utils/mutex.js';
import { wrapServiceBoundary } from '../../utils/errorHandler.js';
import { generateLevelUpCardAttachment } from '../../utils/levelingCard.js';

const EMERALD_COLOR = '#2ECC71';

export const addXp = wrapServiceBoundary(async function addXp(client, guild, member, xpToAdd) {
  const lockKey = `leveling:${guild.id}:${member.user.id}`;
  return await Mutex.runExclusive(lockKey, async () => {
    if (!xpToAdd || xpToAdd <= 0) {
      return null;
    }

    const config = await getLevelingConfig(client, guild.id);

    if (!config.enabled) {
      return null;
    }

    const levelData = await getUserLevelData(client, guild.id, member.user.id);
    const initialLevel = levelData.level;

    levelData.xp += xpToAdd;
    levelData.totalXp += xpToAdd;
    levelData.lastMessage = Date.now();

    let xpNeededForNextLevel = getXpForLevel(levelData.level);
    let didLevelUp = false;

    while (levelData.xp >= xpNeededForNextLevel && levelData.level < 1000) {
      levelData.xp -= xpNeededForNextLevel;
      levelData.level += 1;
      didLevelUp = true;
      xpNeededForNextLevel = getXpForLevel(levelData.level);

      logger.info(`✦ ${member.user.tag} leveled up to level ${levelData.level} in ${guild.name}`);
    }

    if (didLevelUp) {
      if (config.roleRewards) {
        await syncHighestRoleReward(guild, member, config.roleRewards, levelData.level);
      }

      if (config.announceLevelUp) {
        await sendLevelUpAnnouncement(guild, member, levelData, config, initialLevel);
      }

      try {
        await logEvent({
          client,
          guildId: guild.id,
          eventType: EVENT_TYPES.LEVELING_LEVELUP,
          data: {
            title: 'Level Up',
            lines: [
              formatLogLine('Member', `${member.user.tag} (\`${member.user.id}\`)`),
              formatLogLine('Level Transition', `${initialLevel} ➔ ${levelData.level}`),
              formatLogLine('Levels Gained', (levelData.level - initialLevel).toString()),
              formatLogLine('Total XP', levelData.totalXp.toString()),
            ],
            userId: member.user.id,
          },
        });
      } catch (logError) {
        logger.debug('Failed to log leveling event:', logError.message);
      }
    }

    await saveUserLevelData(client, guild.id, member.user.id, levelData);

    return {
      oldLevel: initialLevel,
      level: levelData.level,
      xp: levelData.xp,
      totalXp: levelData.totalXp,
      xpNeeded: getXpForLevel(levelData.level + 1),
      leveledUp: didLevelUp,
    };
  });
}, {
  service: 'xpSystem',
  operation: 'addXp',
  userMessage: 'Failed to award XP. Please try again.',
});

async function syncHighestRoleReward(guild, member, roleRewards, currentLevel) {
  try {
    const entries = Object.entries(roleRewards)
      .map(([reqLevel, roleId]) => ({
        reqLevel: Number(reqLevel),
        roleId: String(roleId),
      }))
      .filter(entry => Number.isFinite(entry.reqLevel) && entry.roleId)
      .sort((a, b) => a.reqLevel - b.reqLevel);

    if (entries.length === 0) {
      return;
    }

    const earnedEntries = entries.filter(entry => entry.reqLevel <= currentLevel);
    const highestEntry = earnedEntries.length > 0 ? earnedEntries[earnedEntries.length - 1] : null;
    const highestRoleId = highestEntry ? highestEntry.roleId : null;

    for (const entry of entries) {
      if (entry.roleId !== highestRoleId && member.roles.cache.has(entry.roleId)) {
        const oldRole = guild.roles.cache.get(entry.roleId);
        await member.roles.remove(entry.roleId, `Replaced by higher level reward at level ${currentLevel}`).catch(err => {
          logger.warn(`Could not remove lower level role ${entry.roleId} from ${member.user.id}:`, err.message);
        });
        if (oldRole) {
          logger.info(`✦ Removed lower role ${oldRole.name} from ${member.user.tag} (level ${currentLevel})`);
        }
      }
    }

    if (highestEntry) {
      const highestRole = guild.roles.cache.get(highestEntry.roleId);
      if (!highestRole) {
        logger.warn(`Role ${highestEntry.roleId} not found for level ${highestEntry.reqLevel} reward in guild ${guild.id}`);
        return;
      }

      if (!member.roles.cache.has(highestEntry.roleId)) {
        await member.roles.add(highestRole, `Level ${highestEntry.reqLevel} highest reward (at level ${currentLevel})`);
        logger.info(`✦ Awarded highest role ${highestRole.name} to ${member.user.tag} for level ${currentLevel}`);
      }
    }
  } catch (error) {
    logger.error(`Failed to sync role rewards for ${member.user.id}:`, error);
  }
}

async function sendLevelUpAnnouncement(guild, member, levelData, config, oldLevel) {
  try {
    const levelUpChannel = config.levelUpChannel
      ? guild.channels.cache.get(config.levelUpChannel)
      : guild.systemChannel;

    if (!levelUpChannel || !levelUpChannel.isTextBased()) {
      return;
    }

    const permissions = levelUpChannel.permissionsFor(guild.members.me);
    if (!permissions || !permissions.has(['SendMessages', 'AttachFiles'])) {
      logger.warn(`Missing permissions to send level-up card in ${levelUpChannel.id}`);
      return;
    }

    const nextXp = getXpForLevel(levelData.level + 1);
    const message = (config.levelUpMessage || '{user} leveled up from **{oldLevel}** ➔ **{level}**!')
      .replace(/{user}/g, member.toString())
      .replace(/{oldLevel}/g, oldLevel)
      .replace(/{level}/g, levelData.level)
      .replace(/{xp}/g, levelData.xp)
      .replace(/{xpNeeded}/g, nextXp);

    const cardAttachment = await generateLevelUpCardAttachment({
      user: member.user,
      displayName: member.displayName,
      oldLevel,
      newLevel: levelData.level,
    });

    const embed = new EmbedBuilder()
      .setColor(EMERALD_COLOR)
      .setTitle('Level Up')
      .setDescription(message)
      .setThumbnail(member.user.displayAvatarURL({ extension: 'png', size: 128 }));

    if (cardAttachment) {
      const fileName = cardAttachment.name || 'levelup-card.png';
      cardAttachment.setName(fileName);
      embed.setImage(`attachment://${fileName}`);
    }

    await levelUpChannel.send({
      embeds: [embed],
      files: cardAttachment ? [cardAttachment] : [],
    }).catch(error => {
      logger.error(`Failed to send level up message in channel ${levelUpChannel.id}:`, error);
    });
  } catch (error) {
    logger.error('Error sending level up announcement:', error);
  }
}
