import { Events } from 'discord.js';
import { recordDeleted } from '../services/snipeCache.js';

// Separate from messageDelete.js on purpose: the event loader registers one handler per file,
// so this runs next to the logging handler without touching it.
export default {
  name: Events.MessageDelete,
  once: false,

  async execute(message) {
    recordDeleted(message);
  },
};
