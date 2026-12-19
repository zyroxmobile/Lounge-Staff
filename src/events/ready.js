import { Events } from "discord.js";
import { logger, startupLog } from "../utils/logger.js";
import { botConfig } from "../config/bot.js";
import { reconcileTicketPanels, reconcileVerificationPanels, reconcileReactionRolePanelHealth } from "../services/panelHealthService.js";
import { reconcileLevelRoles } from "../services/leveling/levelRoleSyncService.js";
import { initRiffyAfterReady } from "../services/music/riffySetup.js";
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

      if (client.config?.features?.music) {
        initRiffyAfterReady(client);
      }

      if (typeof reconcileReactionRoleMessages === "function") {
        const reconciliationSummary = await reconcileReactionRoleMessages(client);
        startupLog(
          `Reaction role reconciliation: scanned ${reconciliationSummary.scannedMessages}, removed ${reconciliationSummary.removedMessages}, errors ${reconciliationSummary.errors}`
        );
      }

      const ticketPanelSummary = await reconcileTicketPanels(client);
      startupLog(
        `Ticket panel health: scanned ${ticketPanelSummary.scannedGuilds} guilds, healthy ${ticketPanelSummary.healthyPanels}, deleted ${ticketPanelSummary.deletedPanels}, missing channel ${ticketPanelSummary.missingChannels}, recovered ${ticketPanelSummary.recoveredIds}, errors ${ticketPanelSummary.errors}`
      );

      const verificationPanelSummary = await reconcileVerificationPanels(client);
      startupLog(
        `Verification panel health: scanned ${verificationPanelSummary.scannedGuilds} guilds, healthy ${verificationPanelSummary.healthyPanels}, deleted ${verificationPanelSummary.deletedPanels}, missing channel ${verificationPanelSummary.missingChannels}, recovered ${verificationPanelSummary.recoveredIds}, errors ${verificationPanelSummary.errors}`
      );

      const reactionRolePanelSummary = await reconcileReactionRolePanelHealth(client);
      startupLog(
        `Reaction role panel health: scanned ${reactionRolePanelSummary.scannedPanels} panels, healthy ${reactionRolePanelSummary.healthyPanels}, deleted ${reactionRolePanelSummary.deletedPanels}, missing channel ${reactionRolePanelSummary.missingChannels}, recovered ${reactionRolePanelSummary.recoveredIds}, errors ${reactionRolePanelSummary.errors}`
      );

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

      // Preload leaderboards in the background so the first /rank and /leaderboard are instant.
      warmAllGuildLeaderboardCaches(client).catch((err) => logger.warn('Leaderboard warm-up failed:', err?.message || err));
    } catch (error) {
      logger.error("Error in ready event:", error);
    }
  },
};
