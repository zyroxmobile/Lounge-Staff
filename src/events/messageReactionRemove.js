import { Events } from 'discord.js';
import { getLevelingConfig } from '../services/leveling/leveling.js';
import { recordReactionReceived } from '../services/leveling/activityStats.js';
import { logger } from '../utils/logger.js';

export default {
  name: Events.MessageReactionRemove,

  async execute(reaction, user, client) {
    try {
      if (!user || user.bot) return;
      if (reaction.partial) await reaction.fetch().catch(() => null);
      if (reaction.message?.partial) await reaction.message.fetch().catch(() => null);

      const guild = reaction.message?.guild;
      const author = reaction.message?.author;
      if (!guild || !author || author.bot || author.id === user.id) return;

      const config = await getLevelingConfig(client, guild.id);
      if (!config?.enabled) return;

      await recordReactionReceived(client, guild.id, author.id, -1);
    } catch (error) {
      logger.error('[messageReactionRemove] Reaction statistics update failed:', error);
    }
  },
};
