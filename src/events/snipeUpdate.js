import { Events } from 'discord.js';
import { recordEdited } from '../services/snipeCache.js';

export default {
  name: Events.MessageUpdate,
  once: false,

  async execute(oldMessage, newMessage) {
    recordEdited(oldMessage, newMessage);
  },
};
