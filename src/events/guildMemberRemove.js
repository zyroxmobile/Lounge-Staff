
import { Events } from 'discord.js';
import { deleteUserLevelData } from '../services/leveling/leveling.js';
import { logger } from '../utils/logger.js';

export default {
    name: Events.GuildMemberRemove,
    once: false,

    async execute(member) {
        try {
            const { guild, user } = member;

            await deleteUserLevelData(
                member.client,
                guild.id,
                user.id
            );

            logger.debug(
                `Removed leveling data for user ${user.id} in guild ${guild.id}`
            );
        } catch (error) {
            logger.error(
                'Error handling member departure:',
                error
            );
        }
    }
};
