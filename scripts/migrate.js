import pg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from '../src/utils/logger.js';
import {
  EXPECTED_SCHEMA_LABEL,
  EXPECTED_SCHEMA_VERSION
} from '../src/config/database/schemaVersion.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

dotenv.config({ path: path.join(__dirname, '..', '.env') });

// Import after dotenv so the shared configuration reads the loaded environment.
const { resolvePostgresPoolConfig } = await import(
  '../src/config/database/postgres.js'
);

const {
  tableStatements,
  indexStatements,
  UPDATE_TIMESTAMP_FUNCTION,
  triggerDefinitions
} = await import('../src/utils/database/schema.js');

const {
  assertAllowlistedIdentifier,
  quoteIdentifier
} = await import('../src/utils/sqlIdentifiers.js');

const { Pool } = pg;

const pool = new Pool(resolvePostgresPoolConfig());

const migrationTable =
  process.env.POSTGRES_MIGRATION_TABLE || 'schema_migrations';

const migrationTablePattern = /^[a-z_][a-z0-9_]*$/;

if (!migrationTablePattern.test(migrationTable)) {
  throw new Error(`Invalid migration table name: ${migrationTable}`);
}

const quotedMigrationTable = quoteIdentifier(migrationTable);

const ensureMigrationLedger = async (client) => {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${quotedMigrationTable} (
      version INTEGER PRIMARY KEY,
      label VARCHAR(255) NOT NULL,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
};

const recordSchemaVersion = async (client) => {
  await ensureMigrationLedger(client);

  await client.query(
    `INSERT INTO ${quotedMigrationTable} (version, label)
     VALUES ($1, $2)
     ON CONFLICT (version)
     DO UPDATE SET label = EXCLUDED.label,
                   applied_at = CURRENT_TIMESTAMP`,
    [EXPECTED_SCHEMA_VERSION, EXPECTED_SCHEMA_LABEL]
  );
};

const getCurrentSchemaVersion = async (client) => {
  await ensureMigrationLedger(client);

  const result = await client.query(
    `SELECT version, label, applied_at
     FROM ${quotedMigrationTable}
     ORDER BY version DESC
     LIMIT 1`
  );

  return result.rows.length === 0 ? null : result.rows[0];
};

const createTables = async (client) => {
  logger.info('📊 Creating database tables...');

  for (const statement of tableStatements) {
    try {
      await client.query(statement);
    } catch (error) {
      logger.error(`❌ Error creating table: ${error.message}`);
      throw error;
    }
  }

  logger.info('✅ All tables created successfully');
};

const createIndexes = async (client) => {
  logger.info('📈 Creating indexes...');

  for (const statement of indexStatements) {
    try {
      await client.query(statement);
    } catch (error) {
      logger.error(`❌ Error creating index: ${error.message}`);
      throw error;
    }
  }

  logger.info('✅ All indexes created successfully');
};

const createTriggers = async (client) => {
  logger.info('⏰ Setting up automatic timestamps...');

  await client.query(UPDATE_TIMESTAMP_FUNCTION);

  const allowedTriggerIdentifiers = new Set(
    triggerDefinitions.map((trigger) => trigger.name)
  );

  const allowedTableIdentifiers = new Set(
    triggerDefinitions.map((trigger) => trigger.table)
  );

  for (const { name, table } of triggerDefinitions) {
    try {
      const safeTrigger = quoteIdentifier(
        assertAllowlistedIdentifier(
          name,
          allowedTriggerIdentifiers,
          'Trigger identifier'
        )
      );

      const safeTable = quoteIdentifier(
        assertAllowlistedIdentifier(
          table,
          allowedTableIdentifiers,
          'Trigger table identifier'
        )
      );

      await client.query(
        `DROP TRIGGER IF EXISTS ${safeTrigger} ON ${safeTable};`
      );

      await client.query(
        `CREATE TRIGGER ${safeTrigger}
         BEFORE UPDATE ON ${safeTable}
         FOR EACH ROW
         EXECUTE FUNCTION update_updated_at_column();`
      );
    } catch (error) {
      logger.error(
        `❌ Error creating trigger for ${table}: ${error.message}`
      );
      throw error;
    }
  }

  logger.info('✅ All triggers created successfully');
};

const migrate = async () => {
  const client = await pool.connect();

  try {
    logger.info('🚀 Starting database migration...');

    await createTables(client);
    await createIndexes(client);
    await createTriggers(client);
    await recordSchemaVersion(client);

    logger.info('✨ Migration completed successfully!');
    logger.info(
      `📌 Schema version recorded: v${EXPECTED_SCHEMA_VERSION} (${EXPECTED_SCHEMA_LABEL})`
    );
    logger.info('📚 Your database is now ready for TitanBot.');
  } catch (error) {
    logger.error('❌ Migration failed:', error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
};

const checkMigrationVersion = async () => {
  const client = await pool.connect();

  try {
    const current = await getCurrentSchemaVersion(client);

    if (!current) {
      logger.error(
        `❌ No schema version found in ${migrationTable}. Expected v${EXPECTED_SCHEMA_VERSION}.`
      );
      process.exitCode = 1;
      return;
    }

    const currentVersion = Number(current.version);

    if (currentVersion !== EXPECTED_SCHEMA_VERSION) {
      logger.error(
        `❌ Schema drift detected. Expected v${EXPECTED_SCHEMA_VERSION}, found v${currentVersion}.`
      );
      process.exitCode = 1;
      return;
    }

    logger.info(
      `✅ Schema version check passed (v${currentVersion}, label: ${current.label}).`
    );
  } catch (error) {
    logger.error('❌ Migration check failed:', error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
};

const printMigrationStatus = async () => {
  const client = await pool.connect();

  try {
    const current = await getCurrentSchemaVersion(client);

    if (!current) {
      logger.info(
        `ℹ️ No schema version recorded yet. Expected v${EXPECTED_SCHEMA_VERSION}.`
      );
      return;
    }

    logger.info(`📌 Current schema version: v${current.version}`);
    logger.info(`🏷️ Label: ${current.label}`);
    logger.info(`🕒 Applied at: ${current.applied_at}`);
    logger.info(
      `🎯 Expected: v${EXPECTED_SCHEMA_VERSION} (${EXPECTED_SCHEMA_LABEL})`
    );
  } catch (error) {
    logger.error('❌ Migration status failed:', error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
};

const command = process.argv[2] || 'apply';

try {
  if (command === 'apply') {
    await migrate();
  } else if (command === 'check') {
    await checkMigrationVersion();
  } else if (command === 'status') {
    await printMigrationStatus();
  } else {
    logger.error(
      `Unknown command: ${command}. Use one of: apply, check, status`
    );
    process.exitCode = 1;
    await pool.end();
  }
} catch (error) {
  logger.error('Database command failed:', error);
  process.exitCode = 1;
  await pool.end();
}
