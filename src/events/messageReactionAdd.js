import { Events } from 'discord.js';
import { getLevelingConfig } from '../services/leveling/leveling.js';
import { addXp } from '../services/leveling/xpSystem.js';
import { evaluateReactionXp } from '../services/leveling/reactionXp.js';
import { recordReactionReceived } from '../services/leveling/activityStats.js';
import { logger } from '../utils/logger.js';

export default {
  name: Events.MessageReactionAdd,

  async execute(reaction, user, client) {
    try {
      if (!user || user.bot) return;

      if (reaction.partial) {
        await reaction.fetch().catch(() => null);
      }

      if (reaction.message?.partial) {
        await reaction.message.fetch().catch(() => null);
      }

      const guild = reaction.message?.guild;
      if (!guild) return;

      const config = await getLevelingConfig(
        client,
        guild.id
      );

      if (!config?.enabled) return;

      const authorId = reaction.message.author?.id;
      if (authorId && authorId !== user.id && !reaction.message.author?.bot) {
        await recordReactionReceived(client, guild.id, authorId, 1);
      }

      if (config?.sources?.reaction === false) return;

      const reactorMember =
        guild.members.cache.get(user.id) ||
        await guild.members.fetch(user.id).catch(() => null);

      const reactorRoleIds = reactorMember
        ? [...reactorMember.roles.cache.keys()]
        : [];

      let authorRoleIds = [];

      if (authorId && authorId !== user.id) {
        const authorMember =
          guild.members.cache.get(authorId) ||
          await guild.members.fetch(authorId).catch(() => null);

        authorRoleIds = authorMember
          ? [...authorMember.roles.cache.keys()]
          : [];
      }

      const awards = evaluateReactionXp({
        reaction,
        user,
        config,
        reactorRoleIds,
        authorRoleIds,
      });

      for (const award of awards) {
        const targetMember =
          guild.members.cache.get(award.userId) ||
          await guild.members.fetch(award.userId).catch(() => null);

        if (!targetMember || targetMember.user?.bot) continue;

        await addXp(
          client,
          guild,
          targetMember,
          award.xp,
          {
            source: 'reaction',
            channel: reaction.message.channel || null,
            skipPipeline: true,
            eventKey: award.eventKey,
            announce: true,
          }
        );
      }
    } catch (error) {
      logger.error(
        '[messageReactionAdd] XP evaluation failed:',
        error
      );
    }
  },
};
