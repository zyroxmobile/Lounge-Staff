
import { Events } from 'discord.js';
import { logger, startupLog } from '../utils/logger.js';
import { botConfig } from '../config/bot.js';
import { reconcileLevelRoles } from '../services/leveling/levelRoleSyncService.js';
import { startXpResetScheduler } from '../services/leveling/xpSystem.js';
import { warmAllGuildLeaderboardCaches } from '../services/leveling/leaderboardCache.js';
import { startVoiceXpSweeper } from './voiceStateUpdate.js';

let voiceXpSweeperStarted = false;

export default {
    name: Events.ClientReady,
    once: true,

    async execute(client) {
        try {
            const presence = client.config?.bot?.presence || botConfig.presence;

            if (presence) {
                client.user.setPresence(presence);
            }

            startupLog(`Ready! Logged in as ${client.user.tag}`);
            startupLog(`Serving ${client.guilds.cache.size} guild(s)`);
            startupLog(`Loaded ${client.commands.size} commands`);

            const levelRoleSummary = await reconcileLevelRoles(client);

            startupLog(
                `Level role sync: scanned ${levelRoleSummary.scannedGuilds} guilds, pruned ${levelRoleSummary.prunedRewardEntries} stale rewards, re-awarded ${levelRoleSummary.rolesReAwarded} roles, errors ${levelRoleSummary.errors}`
            );

            startXpResetScheduler(client);

            if (!voiceXpSweeperStarted) {
                voiceXpSweeperStarted = true;
                startVoiceXpSweeper(client, 60_000);
                startupLog('Voice XP sweeper started (60s interval)');
            }

            warmAllGuildLeaderboardCaches(client).catch((error) => {
                logger.warn(
                    'Leaderboard warm-up failed:',
                    error?.message || error
                );
            });
        } catch (error) {
            logger.error('Error in ready event:', error);
        }
    },
};
