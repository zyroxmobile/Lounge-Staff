import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType,
    MessageFlags,
    SlashCommandBuilder,
} from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { getItemDefinition, getRarityColor } from '../../config/economy/itemCatalog.js';
import { applyEconomyOutcome } from '../../services/economyItemService.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const COOLDOWN_MS = 15_000;
const CREATURES = [
    { name: 'Moon Hare', emoji: '🐇', habitat: 'the quiet woodland edge', habitatKey: 'Woodland', reward: 'wildlife_notes' },
    { name: 'Glasswing Moth', emoji: '🦋', habitat: 'the lantern garden', habitatKey: 'Garden', reward: 'moonlit_feather' },
    { name: 'Amber Fox', emoji: '🦊', habitat: 'the old village trail', habitatKey: 'Village Trail', reward: 'feather_bundle' },
    { name: 'Crystal Tortoise', emoji: '🐢', habitat: 'the rocky stream', habitatKey: 'Stream', reward: 'polished_shard' },
];
const SYMBOLS = ['🐾', '🍃', '🌙', '💎'];

function shuffled(values) {
    const copy = [...values];
    for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

function buildChallenge(creature) {
    const modes = ['marker', 'habitat', 'memory'];
    const mode = modes[Math.floor(Math.random() * modes.length)];

    if (mode === 'habitat') {
        const labels = shuffled([creature.habitatKey, 'Meadow', 'Market Square', 'Old Station']).slice(0, 3);
        if (!labels.includes(creature.habitatKey)) labels[0] = creature.habitatKey;
        const choices = shuffled(labels).map((label) => ({
            label: label.slice(0, 80),
            value: label,
            correct: label === creature.habitatKey,
        }));
        return {
            mode,
            prompt: `**Habitat check:** Where did you spot the ${creature.name}? Choose its habitat.`,
            answer: `Correct habitat: ${creature.habitatKey}`,
            choices,
        };
    }

    if (mode === 'memory') {
        const sequence = [
            SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)],
            SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)],
        ];
        const correctLabel = sequence.join('  →  ');
        const alternatives = new Set([correctLabel]);
        while (alternatives.size < 3) {
            const candidate = [
                SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)],
                SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)],
            ].join('  →  ');
            alternatives.add(candidate);
        }
        const choices = shuffled([...alternatives]).map((label) => ({
            label,
            value: label,
            correct: label === correctLabel,
        }));
        return {
            mode,
            prompt: `**Memory check:** Remember this two-part trail sequence, then select the matching sequence below.\n\n**Sequence:** ${correctLabel}`,
            answer: `Correct sequence: ${correctLabel}`,
            choices,
        };
    }

    const target = SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
    const choices = shuffled([target, ...shuffled(SYMBOLS.filter((symbol) => symbol !== target)).slice(0, 2)])
        .map((symbol) => ({ label: symbol, value: symbol, correct: symbol === target }));
    return {
        mode,
        prompt: `**Trail-marker check:** Remember the marker and select the same one below.\n\n**Marker:** ${target}`,
        answer: `Correct trail marker: ${target}`,
        choices,
    };
}

function usableTrackingKit(record) {
    return Boolean(
        record?.itemState?.equipped === true &&
        (record.itemState.durability == null || Number(record.itemState.durability) > 0)
    );
}

export default {
    data: new SlashCommandBuilder()
        .setName('hunt')
        .setDescription('Track and safely observe wildlife in a short skill encounter')
        .addBooleanOption(option => option
            .setName('use_snack')
            .setDescription('Use a Trail Snack from your inventory to improve a successful observation')
            .setRequired(false)),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
        if (!deferred) return;

        const creature = CREATURES[Math.floor(Math.random() * CREATURES.length)];
        const challenge = buildChallenge(creature);
        const prefix = `hunt:${interaction.id}:`;
        const row = new ActionRowBuilder().addComponents(
            ...challenge.choices.map((choice, index) => new ButtonBuilder()
                .setCustomId(`${prefix}${index}`)
                .setLabel(choice.label)
                .setStyle(ButtonStyle.Secondary))
        );

        const useSnack = interaction.options.getBoolean('use_snack') || false;
        const prompt = createEmbed({
            title: `${creature.emoji} Wildlife Encounter: ${creature.name}`,
            description: `You spotted a **${creature.name}** near ${creature.habitat}. This is a peaceful observation encounter.\n\n${challenge.prompt}\n\nYou have 30 seconds. A Trail Snack is only consumed if the observation succeeds.`,
            color: 'info',
        });
        await InteractionHelper.safeEditReply(interaction, { embeds: [prompt], components: [row] });
        const message = await interaction.fetchReply();
        let resolved = false;
        let processing = false;
        const collector = message.createMessageComponentCollector({
            componentType: ComponentType.Button,
            time: 30_000,
            filter: (button) => button.customId.startsWith(prefix),
        });

        collector.on('collect', async (button) => {
            if (button.user.id !== interaction.user.id) {
                await button.reply({
                    content: 'This wildlife encounter belongs to the member who started it.',
                    flags: MessageFlags.Ephemeral,
                }).catch(() => {});
                return;
            }
            if (processing || resolved) {
                await button.reply({ content: 'This encounter is already being resolved.', flags: MessageFlags.Ephemeral }).catch(() => {});
                return;
            }
            processing = true;
            resolved = true;
            await button.deferUpdate().catch(() => {});
            collector.stop('completed');

            try {
                const selectedIndex = Number(button.customId.slice(prefix.length));
                const selected = challenge.choices[selectedIndex];
                if (!selected) throw new Error('Invalid encounter selection.');
                const matched = selected.correct === true;
                const now = Date.now();
                const outcome = await applyEconomyOutcome(client, {
                    guildId: interaction.guildId,
                    userId: interaction.user.id,
                    idempotencyKey: `hunt:${interaction.id}`,
                    transactionType: 'hunt_observation',
                    description: `Wildlife observation: ${creature.name}; mode=${challenge.mode}; matched=${matched}`,
                    currencyAmount: 0,
                    metadataUpdater: (current, balances, inventory, details) => {
                        const cooldowns = { ...(current.cooldowns || {}) };
                        const remaining = (Number(cooldowns.hunt) || 0) + COOLDOWN_MS - now;
                        if (remaining > 0) {
                            throw createError('Hunt cooldown active', ErrorTypes.RATE_LIMIT,
                                `Your next observation is available in **${Math.ceil(remaining / 1000)} seconds**.`,
                                { remaining, cooldownType: 'hunt' });
                        }

                        const inventoryNext = { ...(current.inventory || {}) };
                        const snackCount = Number(inventory.trail_snack) || 0;
                        const preparedSnackValid = Boolean(
                            current.preparedTrailSnack === true &&
                            Number(current.preparedTrailSnackUntil) > now
                        );
                        if (useSnack && snackCount < 1) {
                            throw createError('Trail Snack not owned', ErrorTypes.USER_INPUT,
                                'You selected a Trail Snack, but you do not have one in your inventory.');
                        }

                        const kit = details?.tracking_kit;
                        const kitActive = usableTrackingKit(kit);
                        const kitLevel = Math.max(0, Number(kit?.itemState?.upgradeLevel) || 0);
                        const kitPlan = kit?.definition?.upgradePlan || [];
                        const kitUpgradeBonus = kitPlan.slice(0, kitLevel).reduce(
                            (sum, entry) => sum + (Number(entry.bonus) || 0), 0
                        );
                        const assistedChance = Math.min(0.4, 0.25 + kitUpgradeBonus);
                        const success = matched || (kitActive && Math.random() < assistedChance);
                        const usesBagSnack = success && useSnack;
                        const usesPreparedSnack = success && !useSnack && preparedSnackValid;

                        let rewardId = null;
                        if (success) {
                            rewardId = (usesBagSnack || usesPreparedSnack || kitActive) && Math.random() < 0.45
                                ? 'moonlit_feather'
                                : creature.reward;
                            inventoryNext[rewardId] = (Number(inventoryNext[rewardId]) || 0) + 1;
                        }
                        if (usesBagSnack) inventoryNext.trail_snack = Math.max(0, snackCount - 1);

                        const nextMetadata = {
                            ...current,
                            inventory: inventoryNext,
                            cooldowns: { ...cooldowns, hunt: now },
                        };
                        if (usesPreparedSnack) {
                            nextMetadata.preparedTrailSnack = false;
                            nextMetadata.preparedTrailSnackUntil = null;
                        }

                        const inventoryStateChanges = [];
                        if (kitActive && kit.itemState.durability != null) {
                            const nextDurability = Math.max(0, Number(kit.itemState.durability) - 1);
                            inventoryStateChanges.push({
                                itemId: 'tracking_kit',
                                patch: {
                                    durability: nextDurability,
                                    ...(nextDurability === 0 ? { equipped: false } : {}),
                                },
                            });
                        }

                        const reward = rewardId ? getItemDefinition(rewardId) : null;
                        const receipt = {
                            creature: creature.name,
                            creatureEmoji: creature.emoji,
                            challengeMode: challenge.mode,
                            matched,
                            success,
                            rewardId,
                            rewardName: reward?.name || null,
                            rewardEmoji: reward?.emoji || null,
                            rarity: reward?.rarity || null,
                            usedSnack: Boolean(usesBagSnack || usesPreparedSnack),
                            preparedSnack: Boolean(usesPreparedSnack),
                            trackingKitUsed: kitActive,
                            completedAt: now,
                        };
                        nextMetadata.lastHuntReceipt = receipt;
                        return {
                            metadata: nextMetadata,
                            inventoryStateChanges,
                            description: `Wildlife encounter ${creature.name}; challenge=${challenge.mode}; success=${success}; snack=${receipt.usedSnack}`,
                            result: receipt,
                        };
                    },
                });

                const result = outcome.result || {};
                const description = result.success
                    ? `You safely observed **${result.creatureEmoji || creature.emoji} ${result.creature || creature.name}** and recorded **${result.rewardEmoji || '📓'} ${result.rewardName || 'field notes'}** in your inventory.`
                    : `The **${creature.name}** slipped quietly back into its habitat before you could record a useful observation. No reward or Trail Snack was consumed.`;
                const extra = `${result.usedSnack ? '\n🍎 One Trail Snack was used.' : ''}${result.trackingKitUsed ? '\n🔭 Your Tracking Kit assisted the observation and lost 1 durability.' : ''}`;
                const embed = createEmbed({
                    title: outcome.duplicate ? '🔭 Encounter Already Recorded' : result.success ? '🔭 Observation Recorded!' : '🔭 Observation Missed',
                    description: `${description}${extra}`,
                    color: result.rarity ? getRarityColor(result.rarity) : result.success ? 'success' : 'warning',
                });
                await InteractionHelper.safeEditReply(interaction, { embeds: [embed], components: [] });
            } catch (error) {
                await InteractionHelper.safeEditReply(interaction, {
                    embeds: [createEmbed({ title: 'Encounter Could Not Be Completed', description: error.userMessage || 'Your encounter could not be saved. No item or Crystal was consumed.', color: 'warning' })],
                    components: [],
                });
            }
        });

        collector.on('end', async (collected, reason) => {
            if (reason === 'time' && !resolved) {
                await InteractionHelper.safeEditReply(interaction, {
                    embeds: [createEmbed({ title: 'Encounter Expired', description: 'The wildlife moved on. No cooldown, item or Crystal was consumed.', color: 'warning' })],
                    components: [],
                });
            }
        });
    }, { command: 'hunt' }),
};
