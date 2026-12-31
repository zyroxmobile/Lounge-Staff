import { spawnSync } from 'node:child_process';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import { resolvePostgresPoolConfig } from '../src/config/database/postgres.js';
import { logger } from '../src/utils/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { Pool } = pg;

function parseArgs(argv) {
  const args = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;

    const separator = token.indexOf('=');

    if (separator !== -1) {
      args[token.slice(2, separator)] = token.slice(separator + 1);
      continue;
    }

    const key = token.slice(2);
    const next = argv[i + 1];

    if (!next || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }

  return args;
}

function resolveSslMode(databaseUrl) {
  const explicit = process.env.POSTGRES_SSL?.toLowerCase();

  if (explicit === 'false' || explicit === '0') return 'disable';
  if (explicit === 'true' || explicit === '1') return 'require';

  try {
    const mode = new URL(databaseUrl).searchParams.get('sslmode');
    if (mode && ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(mode)) {
      return mode;
    }
  } catch {
    // URL validation is handled separately.
  }

  if (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID) {
    return 'require';
  }

  return process.env.NODE_ENV === 'production' ? 'require' : 'disable';
}

function resolveSourceDatabaseUrl() {
  const configuredUrl = String(
    process.env.POSTGRES_URL || process.env.DATABASE_URL || ''
  ).trim();

  if (configuredUrl) {
    let parsed;

    try {
      parsed = new URL(configuredUrl);
    } catch {
      throw new Error('The configured PostgreSQL database URL is invalid.');
    }

    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
      throw new Error('The database URL must use PostgreSQL.');
    }

    return configuredUrl;
  }

  const parsed = new URL('postgresql://localhost');
  parsed.hostname = process.env.POSTGRES_HOST || 'localhost';
  parsed.port = process.env.POSTGRES_PORT || '5432';
  parsed.pathname = `/${process.env.POSTGRES_DB || 'titanbot'}`;
  parsed.username = process.env.POSTGRES_USER || 'postgres';
  parsed.password = process.env.POSTGRES_PASSWORD || '';

  return parsed.toString();
}

function databaseUrlForName(sourceUrl, databaseName) {
  const parsed = new URL(sourceUrl);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function quoteGeneratedIdentifier(identifier) {
  if (!/^[a-zA-Z0-9_]+$/.test(identifier)) {
    throw new Error('Invalid generated database identifier.');
  }

  return `"${identifier}"`;
}

function runCommand(command, args, env) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: 'pipe',
    shell: process.platform === 'win32',
    env
  });

  if (result.error) {
    throw new Error(`${command} could not be executed: ${result.error.message}`);
  }

  if (result.status !== 0) {
    throw new Error(
      `${command} failed with exit code ${result.status}: ${
        result.stderr || result.stdout || 'Unknown error'
      }`
    );
  }

  return result.stdout;
}

async function pruneBackups(backupDir, retentionDays) {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return;

  const entries = await readdir(backupDir, { withFileTypes: true });
  const cutoff = Date.now() - retentionDays * 86400000;

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.dump')) continue;

    const fullPath = path.join(backupDir, entry.name);
    const fileStats = await stat(fullPath);

    if (fileStats.mtimeMs < cutoff) {
      await unlink(fullPath);
    }
  }
}

function createTimestamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');

  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const sourceUrl = resolveSourceDatabaseUrl();

  const env = {
    ...process.env,
    PGSSLMODE: resolveSslMode(sourceUrl)
  };

  const keepDatabase = args['keep-db'] === true || args['keep-db'] === 'true';

  const retentionDays = Number.parseInt(
    args['retention-days'] || process.env.BACKUP_RETENTION_DAYS || '14',
    10
  );

  const backupDir = path.resolve(
    args['backup-dir'] || process.env.BACKUP_DIR || path.join(process.cwd(), 'backups')
  );

  await mkdir(backupDir, { recursive: true });

  runCommand('pg_dump', ['--version'], env);
  runCommand('pg_restore', ['--version'], env);

  const stamp = createTimestamp();
  const backupPath = path.join(backupDir, `restore-drill-${stamp}.dump`);
  const drillDatabaseName = `titanbot_restore_drill_${stamp}`;

  const maintenanceUrl = databaseUrlForName(sourceUrl, 'postgres');
  const drillUrl = databaseUrlForName(sourceUrl, drillDatabaseName);

  const poolConfig = resolvePostgresPoolConfig();
  const maintenancePool = new Pool({
    ...poolConfig,
    connectionString: maintenanceUrl
  });

  let databaseCreated = false;

  logger.info('Starting PostgreSQL restore drill', {
    event: 'restore_drill.start',
    drillDatabaseName
  });

  try {
    runCommand('pg_dump', [
      '--format=custom',
      '--no-owner',
      '--no-privileges',
      '--file',
      backupPath,
      sourceUrl
    ], env);

    const backupStats = await stat(backupPath);

    if (!backupStats.isFile() || backupStats.size <= 0) {
      throw new Error('Restore drill backup is missing or empty.');
    }

    const client = await maintenancePool.connect();

    try {
      await client.query(
        `CREATE DATABASE ${quoteGeneratedIdentifier(drillDatabaseName)} TEMPLATE template0`
      );
      databaseCreated = true;
    } finally {
      client.release();
    }

    runCommand('pg_restore', [
      '--exit-on-error',
      '--clean',
      '--if-exists',
      '--no-owner',
      '--no-privileges',
      '--no-password',
      '--dbname',
      drillUrl,
      backupPath
    ], env);

    const verificationPool = new Pool({
      ...poolConfig,
      connectionString: drillUrl
    });

    try {
      const tableResult = await verificationPool.query(
        `SELECT COUNT(*)::int AS count
         FROM information_schema.tables
         WHERE table_schema = 'public'`
      );

      if (Number(tableResult.rows[0]?.count || 0) <= 0) {
        throw new Error('Restore drill failed: no public tables were restored.');
      }

      const migrationResult = await verificationPool.query(
        `SELECT COUNT(*)::int AS count
         FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name = 'schema_migrations'`
      );

      if (Number(migrationResult.rows[0]?.count || 0) <= 0) {
        throw new Error('Restore drill failed: schema_migrations is missing.');
      }
    } finally {
      await verificationPool.end();
    }

    logger.info('PostgreSQL restore drill completed successfully', {
      event: 'restore_drill.completed',
      drillDatabaseName,
      backupPath
    });

    process.stdout.write(`Restore drill completed successfully: ${backupPath}\n`);
  } finally {
    try {
      if (databaseCreated && !keepDatabase) {
        const client = await maintenancePool.connect();

        try {
          await client.query(
            `SELECT pg_terminate_backend(pid)
             FROM pg_stat_activity
             WHERE datname = $1
               AND pid <> pg_backend_pid()`,
            [drillDatabaseName]
          );

          await client.query(
            `DROP DATABASE IF EXISTS ${quoteGeneratedIdentifier(drillDatabaseName)}`
          );
        } finally {
          client.release();
        }
      }
    } finally {
      await maintenancePool.end();
      await pruneBackups(backupDir, retentionDays);
    }
  }
}

run().catch((error) => {
  logger.error('PostgreSQL restore drill failed', {
    event: 'restore_drill.failed',
    error: error.message
  });

  process.exitCode = 1;
});
