import { SlashCommandBuilder } from 'discord.js';
import { successEmbed, warningEmbed } from '../../utils/embeds.js';
import { getEconomyData, setEconomyData, formatCurrency } from '../../utils/economy.js';
import { withErrorHandling, createError, ErrorTypes } from '../../utils/errorHandler.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const BASE_WIN_CHANCE = 0.42;
const CLOVER_WIN_BONUS = 0.12;
const CHARM_WIN_BONUS = 0.08;
const PAYOUT_MULTIPLIER = 2.0;
const GAMBLE_COOLDOWN = 5 * 60 * 1000;

export default {
    data: new SlashCommandBuilder()
        .setName('gamble')
        .setDescription('Wager Crystals in the casino for a chance to double your payout')
        .addIntegerOption(option =>
            option
                .setName('amount')
                .setDescription('Amount of Crystals to wager')
                .setRequired(true)
                .setMinValue(1)
        ),

    execute: withErrorHandling(async (interaction, config, client) => {
        const deferred = await InteractionHelper.safeDefer(interaction);
        if (!deferred) return;

        const userId = interaction.user.id;
        const guildId = interaction.guildId;
        const betAmount = interaction.options.getInteger('amount');
        const now = Date.now();

        const userData = await getEconomyData(client, guildId, userId);
        userData.inventory = userData.inventory || {};

        const lastGamble = userData.lastGamble || 0;
        const cloverCount = userData.inventory.lucky_clover || 0;
        const charmCount = userData.inventory.lucky_charm || 0;

        if (now < lastGamble + GAMBLE_COOLDOWN) {
            const remaining = lastGamble + GAMBLE_COOLDOWN - now;
            const minutes = Math.floor(remaining / (1000 * 60));
            const seconds = Math.floor((remaining % (1000 * 60)) / 1000);

            throw createError(
                'Gamble cooldown active',
                ErrorTypes.RATE_LIMIT,
                `You need to cool down before wagering again. Wait **${minutes}m ${seconds}s**.`,
                { remaining, cooldownType: 'gamble' }
            );
        }

        if ((userData.wallet || 0) < betAmount) {
            throw createError(
                'Insufficient pouch Crystals for gamble',
                ErrorTypes.VALIDATION,
                `You only have **${formatCurrency(userData.wallet || 0)}** in your pouch, but you tried to wager **${formatCurrency(betAmount)}**.`,
                { required: betAmount, current: userData.wallet || 0 }
            );
        }

        let winChance = BASE_WIN_CHANCE;
        let boostMessage = '';
        let usedClover = false;
        let usedCharm = false;

        if (cloverCount > 0) {
            winChance += CLOVER_WIN_BONUS;
            userData.inventory.lucky_clover = cloverCount - 1;
            boostMessage = '\n🍀 **Lucky Clover Consumed:** +12% win chance!';
            usedClover = true;
        } else if (charmCount > 0) {
            winChance += CHARM_WIN_BONUS;
            userData.inventory.lucky_charm = charmCount - 1;
            boostMessage = `\n🔮 **Casino Lucky Charm Used (${charmCount - 1} left):** +8% win chance!`;
            usedCharm = true;
        }

        const win = Math.random() < winChance;
        let cashChange = 0;
        let resultEmbed;

        if (win) {
            const amountWon = Math.floor(betAmount * PAYOUT_MULTIPLIER);
            cashChange = amountWon - betAmount;

            resultEmbed = successEmbed(
                '🎰 Casino Win!',
                `You won **${formatCurrency(amountWon)}** on a **${formatCurrency(betAmount)}** wager!${boostMessage}`
            );
        } else {
            cashChange = -betAmount;

            resultEmbed = warningEmbed(
                '🎲 House Took This Round',
                `You lost your **${formatCurrency(betAmount)}** wager.${boostMessage}`
            );
        }

        userData.wallet = Math.max(0, (userData.wallet || 0) + cashChange);
        userData.lastGamble = now;

        await setEconomyData(client, guildId, userId, userData);

        resultEmbed.addFields({
            name: 'New Pouch Balance',
            value: formatCurrency(userData.wallet),
            inline: true,
        });

        if (usedClover) {
            resultEmbed.setFooter({
                text: `${userData.inventory.lucky_clover} Lucky Clovers left • Win chance: ${Math.round(winChance * 100)}%`,
            });
        } else if (usedCharm) {
            resultEmbed.setFooter({
                text: `${userData.inventory.lucky_charm} Lucky Charm uses left • Win chance: ${Math.round(winChance * 100)}%`,
            });
        } else {
            resultEmbed.setFooter({
                text: `Next wager in 5m • Base win chance: ${Math.round(BASE_WIN_CHANCE * 100)}%`,
            });
        }

        await InteractionHelper.safeEditReply(interaction, { embeds: [resultEmbed] });
    }, { command: 'gamble' })
};
