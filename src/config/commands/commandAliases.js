
/**
 * Command Aliases Configuration
 * Contains aliases only for retained Core, Economy, and Leveling commands.
 */

export const commandAliases = {
    // Core
    ping: 'ping',
    p: 'ping',
    help: 'help',
    h: 'help',
    info: 'help',
    commands: 'commands',
    cmds: 'commands',

    // Economy
    bal: 'balance',
    money: 'balance',
    cash: 'balance',

    dep: 'deposit',
    with: 'withdraw',

    work: 'work',
    daily: 'daily',
    beg: 'beg',

    gamble: 'gamble',
    bet: 'gamble',

    pay: 'pay',
    give: 'pay',
    send: 'pay',

    shop: 'shop',
    buy: 'buy',
    inventory: 'inventory',
    inv: 'inventory',
    items: 'inventory',

    fish: 'fish',
    heist: 'heist',
    mine: 'mine',
    scavenge: 'scavenge',

    eleaderboard: 'eleaderboard',
    elb: 'eleaderboard',

    // Leveling
    rank: 'rank',
    lvl: 'rank',
    xp: 'rank',

    leaderboard: 'leaderboard',
    lb: 'leaderboard',
    top: 'leaderboard',

    level: 'level',
    levelset: 'levelset',
    xpadd: 'xpadd',
    xpremove: 'xpremove',
};

export const subcommandAliases = {
    l: 'list',
    ls: 'list',
    s: 'set',
    i: 'info',
    r: 'remove',
    rm: 'remove',
    del: 'remove',
    n: 'next',
    sc: 'setchannel',

    a: 'add',
    c: 'complete',
    done: 'complete',
    d: 'complete',

    add: 'add',
    remove: 'remove',
    list: 'list',
};

/**
 * Resolve a command alias to its full command name.
 * @param {string} commandName
 * @returns {string}
 */
export function resolveCommandAlias(commandName) {
    if (typeof commandName !== 'string') return commandName;

    const normalized = commandName.toLowerCase();
    return commandAliases[normalized] || commandName;
}

/**
 * Resolve a subcommand alias to its full subcommand name.
 * @param {string} subcommandName
 * @returns {string}
 */
export function resolveSubcommandAlias(subcommandName) {
    if (typeof subcommandName !== 'string') return subcommandName;

    const normalized = subcommandName.toLowerCase();
    return subcommandAliases[normalized] || subcommandName;
}
