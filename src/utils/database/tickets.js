
import {
    getTicketKey,
    getTicketCounterKey,
} from './keys.js';

function getDatabase(client) {
    const database = client?.db;

    if (
        !database ||
        typeof database.get !== 'function' ||
        typeof database.set !== 'function'
    ) {
        throw new Error('Database is not available.');
    }

    return database;
}

export async function getTicketData(client, guildId, channelId) {
    try {
        const database = getDatabase(client);
        return await database.get(
            getTicketKey(guildId, channelId),
            null
        );
    } catch {
        return null;
    }
}

export async function getOpenTicketCountForUser(
    client,
    guildId,
    userId
) {
    try {
        const database = getDatabase(client);

        if (typeof database.list !== 'function') {
            return 0;
        }

        const prefix = `guild:${guildId}:ticket:`;
        const keys = await database.list(prefix);

        if (!Array.isArray(keys)) {
            return 0;
        }

        let count = 0;

        for (const key of keys) {
            if (key === getTicketCounterKey(guildId)) {
                continue;
            }

            const ticket = await database.get(key, null);

            if (!ticket || typeof ticket !== 'object') {
                continue;
            }

            const ownerId =
                ticket.userId ||
                ticket.ownerId ||
                ticket.creatorId;

            const status = String(
                ticket.status || 'open'
            ).toLowerCase();

            if (
                String(ownerId) === String(userId) &&
                !['closed', 'deleted', 'resolved'].includes(status)
            ) {
                count += 1;
            }
        }

        return count;
    } catch {
        return 0;
    }
}

export async function saveTicketData(
    client,
    guildId,
    channelId,
    ticketData
) {
    try {
        const database = getDatabase(client);

        await database.set(
            getTicketKey(guildId, channelId),
            ticketData
        );

        return true;
    } catch {
        return false;
    }
}

export async function deleteTicketData(
    client,
    guildId,
    channelId
) {
    try {
        const database = getDatabase(client);

        if (typeof database.delete !== 'function') {
            return false;
        }

        await database.delete(
            getTicketKey(guildId, channelId)
        );

        return true;
    } catch {
        return false;
    }
}

export async function getTicketCounter(client, guildId) {
    try {
        const database = getDatabase(client);

        return Number(
            await database.get(
                getTicketCounterKey(guildId),
                0
            )
        ) || 0;
    } catch {
        return 0;
    }
}

export async function incrementTicketCounter(client, guildId) {
    try {
        const database = getDatabase(client);
        const key = getTicketCounterKey(guildId);

        if (typeof database.increment === 'function') {
            return await database.increment(key, 1);
        }

        const nextValue =
            (await getTicketCounter(client, guildId)) + 1;

        await database.set(key, nextValue);

        return nextValue;
    } catch {
        return 0;
    }
}

export async function getGuildTicketStats(client, guildId) {
    try {
        const database = getDatabase(client);

        if (typeof database.list !== 'function') {
            return {
                total: 0,
                open: 0,
                closed: 0,
            };
        }

        const keys = await database.list(
            `guild:${guildId}:ticket:`
        );

        const stats = {
            total: 0,
            open: 0,
            closed: 0,
        };

        if (!Array.isArray(keys)) {
            return stats;
        }

        for (const key of keys) {
            if (key === getTicketCounterKey(guildId)) {
                continue;
            }

            const ticket = await database.get(key, null);

            if (!ticket || typeof ticket !== 'object') {
                continue;
            }

            stats.total += 1;

            const status = String(
                ticket.status || 'open'
            ).toLowerCase();

            if (
                ['closed', 'deleted', 'resolved'].includes(status)
            ) {
                stats.closed += 1;
            } else {
                stats.open += 1;
            }
        }

        return stats;
    } catch {
        return {
            total: 0,
            open: 0,
            closed: 0,
        };
    }
}
