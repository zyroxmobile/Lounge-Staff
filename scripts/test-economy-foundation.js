import 'dotenv/config';
import pg from 'pg';
import { randomInt } from 'node:crypto';

import {
    resolvePostgresPoolConfig,
    pgConfig,
} from '../src/config/database/postgres.js';

import {
    getEconomyAccount,
    ensureEconomyAccount,
} from '../src/services/economyAccountService.js';

import {
    changeBalance,
    changeBalanceWithMetadata,
    transferPouch,
    depositFunds,
    withdrawFunds,
} from '../src/services/economyTransactionService.js';

import {
    getEconomyMetadata,
} from '../src/services/economyMetadataService.js';

import {
    getEconomyData,
    setEconomyData,
} from '../src/utils/economy.js';

const { Pool } = pg;
const tables = pgConfig.tables;

const suffix =
    BigInt(Date.now()) * 1000n +
    BigInt(randomInt(1, 999));

const base = 900000000000000000n + suffix;

const guildId = String(base);
const userA = String(base + 1n);
const userB = String(base + 2n);

const userIds = [userA, userB];
const token = `${Date.now()}-${randomInt(100000, 999999)}`;
const keyPrefix = `phase2test:${token}`;

function assert(condition, message) {
    if (!condition) {
        throw new Error(`ASSERTION FAILED: ${message}`);
    }
}

function assertBalances(account, pouch, bank, label) {
    assert(account, `${label}: account exists`);

    assert(
        account.pouchBalance === pouch,
        `${label}: expected pouch ${pouch}, received ${account.pouchBalance}`,
    );

    assert(
        account.bankBalance === bank,
        `${label}: expected bank ${bank}, received ${account.bankBalance}`,
    );
}

async function ensureIdsAreUnused(pool) {
    const guild = await pool.query(
        `SELECT id FROM ${tables.guilds} WHERE id = $1`,
        [guildId],
    );

    const users = await pool.query(
        `SELECT id FROM ${tables.users}
         WHERE id = ANY($1::varchar[])`,
        [userIds],
    );

    assert(
        guild.rowCount === 0 && users.rowCount === 0,
        'temporary test identifiers must be unused',
    );
}

async function cleanup(pool) {
    await pool.query(
        `DELETE FROM ${tables.economy_transactions}
         WHERE guild_id = $1`,
        [guildId],
    );

    await pool.query(
        `DELETE FROM ${tables.economy_accounts}
         WHERE guild_id = $1`,
        [guildId],
    );

    await pool.query(
        `DELETE FROM ${tables.economy}
         WHERE guild_id = $1`,
        [guildId],
    );

    await pool.query(
        `DELETE FROM ${tables.guild_users}
         WHERE guild_id = $1`,
        [guildId],
    );

    await pool.query(
        `DELETE FROM ${tables.users}
         WHERE id = ANY($1::varchar[])`,
        [userIds],
    );

    await pool.query(
        `DELETE FROM ${tables.guilds}
         WHERE id = $1`,
        [guildId],
    );
}

let pool;
let client;
let cleanupRequired = false;

try {
    pool = new Pool(resolvePostgresPoolConfig());
    client = { db: { pool } };

    await pool.query('SELECT 1');
    await ensureIdsAreUnused(pool);

    cleanupRequired = true;

    await Promise.all([
        ensureEconomyAccount(client, guildId, userA),
        ensureEconomyAccount(client, guildId, userB),
    ]);

    // 1. Sequential cumulative reward test:
    // 1,000 + 10,000 + 1,100 = 12,100.

    await changeBalance(client, {
        guildId,
        userId: userA,
        amount: 1000,
        balanceType: 'pouch',
        direction: 'add',
        transactionType: 'test_daily',
        description: 'Phase 2 acceptance: daily',
        idempotencyKey: `${keyPrefix}:daily`,
    });

    await changeBalance(client, {
        guildId,
        userId: userA,
        amount: 10000,
        balanceType: 'pouch',
        direction: 'add',
        transactionType: 'test_work',
        description: 'Phase 2 acceptance: work',
        idempotencyKey: `${keyPrefix}:work`,
    });

    await changeBalance(client, {
        guildId,
        userId: userA,
        amount: 1100,
        balanceType: 'pouch',
        direction: 'add',
        transactionType: 'test_sale',
        description: 'Phase 2 acceptance: sale simulation',
        idempotencyKey: `${keyPrefix}:sale`,
    });

    let accountA = await getEconomyAccount(
        client,
        guildId,
        userA,
    );

    assertBalances(
        accountA,
        12100,
        0,
        'sequential reward acceptance test',
    );

    // 2. Duplicate interaction protection.

    const duplicateKey = `${keyPrefix}:duplicate`;

    const firstDuplicateTest = await changeBalance(client, {
        guildId,
        userId: userA,
        amount: 250,
        balanceType: 'pouch',
        direction: 'add',
        transactionType: 'test_duplicate',
        description: 'Phase 2 duplicate test',
        idempotencyKey: duplicateKey,
    });

    const secondDuplicateTest = await changeBalance(client, {
        guildId,
        userId: userA,
        amount: 250,
        balanceType: 'pouch',
        direction: 'add',
        transactionType: 'test_duplicate',
        description: 'Phase 2 duplicate test replay',
        idempotencyKey: duplicateKey,
    });

    assert(
        firstDuplicateTest.duplicate === false,
        'first idempotent request should execute',
    );

    assert(
        secondDuplicateTest.duplicate === true,
        'replayed request should be detected',
    );

    accountA = await getEconomyAccount(client, guildId, userA);

    assertBalances(
        accountA,
        12350,
        0,
        'duplicate request test',
    );

    // 3. Concurrent balance increments.

    await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
            changeBalance(client, {
                guildId,
                userId: userA,
                amount: 100,
                balanceType: 'pouch',
                direction: 'add',
                transactionType: 'test_concurrent',
                description: 'Phase 2 concurrency test',
                idempotencyKey: `${keyPrefix}:concurrent:${index}`,
            })
        )
    );

    accountA = await getEconomyAccount(client, guildId, userA);

    assertBalances(
        accountA,
        14350,
        0,
        'concurrent increment test',
    );

    // 4. Metadata persistence without a balance movement.

    await changeBalanceWithMetadata(client, {
        guildId,
        userId: userA,
        amount: null,
        balanceType: 'pouch',
        direction: 'none',
        transactionType: 'test_metadata',
        description: 'Phase 2 metadata test',
        idempotencyKey: `${keyPrefix}:metadata`,

        metadataUpdater: (current) => ({
            amount: 0,
            direction: 'none',
            metadata: {
                ...current,
                phase2TestMarker: token,
            },
            result: {
                marker: token,
            },
        }),
    });

    const metadata = await getEconomyMetadata(
        client,
        guildId,
        userA,
    );

    assert(
        metadata.phase2TestMarker === token,
        'metadata update should persist',
    );

    // 5. Legacy compatibility writer must not overwrite balances.

    const metadataView = await getEconomyData(
        client,
        guildId,
        userA,
    );

    await setEconomyData(
        client,
        guildId,
        userA,
        {
            ...metadataView,
            wallet: 7,
            bank: 9,
            inventory: {
                ...(metadataView.inventory || {}),
                phase2_test_item: 2,
            },
        },
    );

    accountA = await getEconomyAccount(
        client,
        guildId,
        userA,
    );

    assertBalances(
        accountA,
        14350,
        0,
        'legacy compatibility writer balance protection',
    );

    const mergedMetadata = await getEconomyMetadata(
        client,
        guildId,
        userA,
    );

    assert(
        mergedMetadata.phase2TestMarker === token,
        'metadata writer should preserve unrelated metadata',
    );

    assert(
        Number(mergedMetadata.inventory?.phase2_test_item) === 2,
        'metadata writer should save inventory changes',
    );

    // 6. A failed debit must roll back its ledger and metadata.

    let rollbackRejected = false;

    try {
        await changeBalanceWithMetadata(client, {
            guildId,
            userId: userA,
            amount: null,
            balanceType: 'pouch',
            direction: 'remove',
            transactionType: 'test_rollback',
            description: 'Phase 2 rollback test',
            idempotencyKey: `${keyPrefix}:rollback`,

            metadataUpdater: (current, balances) => ({
                amount: balances.pouchBalance + 1,
                direction: 'remove',
                metadata: {
                    ...current,
                    rollbackMarkerMustNotPersist: token,
                },
            }),
        });
    } catch {
        rollbackRejected = true;
    }

    assert(
        rollbackRejected,
        'insufficient-funds transaction should fail',
    );

    accountA = await getEconomyAccount(client, guildId, userA);

    assertBalances(
        accountA,
        14350,
        0,
        'rollback balance test',
    );

    const rollbackLedger = await pool.query(
        `SELECT id
         FROM ${tables.economy_transactions}
         WHERE guild_id = $1
           AND idempotency_key = $2`,
        [guildId, `${keyPrefix}:rollback`],
    );

    assert(
        rollbackLedger.rowCount === 0,
        'failed transaction must not leave a ledger entry',
    );

    const metadataAfterRollback = await getEconomyMetadata(
        client,
        guildId,
        userA,
    );

    assert(
        metadataAfterRollback.rollbackMarkerMustNotPersist !== token,
        'failed transaction must not persist metadata',
    );

    // 7. Deposit test.

    const deposit = await depositFunds(
        client,
        guildId,
        userA,
        400,
        `${keyPrefix}:deposit`,
        1000000,
    );

    assertBalances(
        deposit.balances,
        13950,
        400,
        'deposit test',
    );

    // 8. Withdrawal test.

    const withdrawal = await withdrawFunds(
        client,
        guildId,
        userA,
        100,
        `${keyPrefix}:withdraw`,
    );

    assertBalances(
        withdrawal.balances,
        14050,
        300,
        'withdrawal test',
    );

    // 9. Member-to-member transfer test.

    const transfer = await transferPouch(client, {
        guildId,
        fromUserId: userA,
        toUserId: userB,
        amount: 250,
        description: 'Phase 2 transfer test',
        idempotencyKey: `${keyPrefix}:transfer`,
    });

    assertBalances(
        transfer.senderBalances,
        13800,
        300,
        'transfer sender',
    );

    assertBalances(
        transfer.receiverBalances,
        250,
        0,
        'transfer receiver',
    );

    // 10. Ledger count test.

    const ledger = await pool.query(
        `SELECT COUNT(*)::int AS count
         FROM ${tables.economy_transactions}
         WHERE guild_id = $1
           AND idempotency_key LIKE $2`,
        [guildId, `${keyPrefix}:%`],
    );

    assert(
        ledger.rows[0].count === 27,
        `expected 27 successful ledger entries, received ${ledger.rows[0].count}`,
    );

    // 11. Persistence check after database pool reconnect.

    await pool.end();

    pool = new Pool(resolvePostgresPoolConfig());
    client = { db: { pool } };

    accountA = await getEconomyAccount(
        client,
        guildId,
        userA,
    );

    const accountB = await getEconomyAccount(
        client,
        guildId,
        userB,
    );

    assertBalances(
        accountA,
        13800,
        300,
        'reconnect persistence for sender',
    );

    assertBalances(
        accountB,
        250,
        0,
        'reconnect persistence for receiver',
    );

    console.log('PASS: Sequential rewards accumulate correctly.');
    console.log('PASS: Duplicate requests cannot duplicate rewards.');
    console.log('PASS: Concurrent balance increments are retained.');
    console.log('PASS: Metadata persists independently of balances.');
    console.log('PASS: Legacy metadata writes cannot overwrite balances.');
    console.log('PASS: Failed transactions roll back balance, ledger and metadata.');
    console.log('PASS: Deposits move funds into the bank.');
    console.log('PASS: Withdrawals move funds into the pouch.');
    console.log('PASS: Transfers update both member accounts.');
    console.log('PASS: Successful ledger entries match expected transactions.');
    console.log('PASS: Balances persist after database pool reconnect.');
} catch (error) {
    console.error('FAIL: Phase 2 economy foundation test failed.');
    console.error(error?.stack || error);

    process.exitCode = 1;
} finally {
    if (pool) {
        if (cleanupRequired) {
            try {
                await cleanup(pool);
                console.log('CLEANUP: Temporary Phase 2 test records removed.');
            } catch (cleanupError) {
                console.error(
                    'WARNING: Could not clean up temporary Phase 2 test records:',
                    cleanupError?.message || cleanupError,
                );
                process.exitCode = 1;
            }
        }

        await pool.end().catch(() => {});
    }
}
