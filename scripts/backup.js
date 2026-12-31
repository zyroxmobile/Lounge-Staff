import { spawnSync } from 'node:child_process';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { logger } from '../src/utils/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env') });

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

function resolveDatabaseConnection() {
  const configuredUrl = String(
    process.env.POSTGRES_URL || process.env.DATABASE_URL || ''
  ).trim();

  let databaseUrl = configuredUrl;

  if (databaseUrl) {
    let parsed;

    try {
      parsed = new URL(databaseUrl);
    } catch {
      throw new Error('The configured PostgreSQL connection URL is invalid.');
    }

    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
      throw new Error('The database URL must use PostgreSQL.');
    }
  } else {
    const host = process.env.POSTGRES_HOST || 'localhost';
    const port = process.env.POSTGRES_PORT || '5432';
    const database = process.env.POSTGRES_DB || 'titanbot';
    const user = process.env.POSTGRES_USER || 'postgres';
    const password = process.env.POSTGRES_PASSWORD || '';

    const parsed = new URL('postgresql://localhost');
    parsed.hostname = host;
    parsed.port = port;
    parsed.pathname = `/${database}`;
    parsed.username = user;
    parsed.password = password;
    databaseUrl = parsed.toString();
  }

  return {
    databaseUrl,
    env: {
      ...process.env,
      PGSSLMODE: resolveSslMode(databaseUrl)
    }
  };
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

function createTimestamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');

  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
}

async function pruneBackups(backupDir, retentionDays) {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return;

  const entries = await readdir(backupDir, { withFileTypes: true });
  const cutoff = Date.now() - retentionDays * 86400000;
  let removed = 0;

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.dump')) continue;

    const fullPath = path.join(backupDir, entry.name);
    const fileStats = await stat(fullPath);

    if (fileStats.mtimeMs < cutoff) {
      await unlink(fullPath);
      removed += 1;
    }
  }

  if (removed) {
    logger.info(`Pruned ${removed} old backup file(s)`, {
      event: 'backup.prune.completed',
      removed,
      retentionDays
    });
  }
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const connection = resolveDatabaseConnection();

  const retentionDays = Number.parseInt(
    args['retention-days'] || process.env.BACKUP_RETENTION_DAYS || '14',
    10
  );

  if (!Number.isFinite(retentionDays) || retentionDays < 0) {
    throw new Error('Backup retention days must be a non-negative number.');
  }

  const backupDir = path.resolve(
    args['backup-dir'] || process.env.BACKUP_DIR || path.join(process.cwd(), 'backups')
  );

  const outputPath = args.output
    ? path.resolve(String(args.output))
    : path.join(backupDir, `titanbot-backup-${createTimestamp()}.dump`);

  await mkdir(path.dirname(outputPath), { recursive: true });

  runCommand('pg_dump', ['--version'], connection.env);

  logger.info('Starting PostgreSQL backup', {
    event: 'backup.start',
    outputPath
  });

  runCommand('pg_dump', [
    '--format=custom',
    '--no-owner',
    '--no-privileges',
    '--file',
    outputPath,
    connection.databaseUrl
  ], connection.env);

  const outputStats = await stat(outputPath);

  if (!outputStats.isFile() || outputStats.size <= 0) {
    throw new Error('Backup verification failed: output file is missing or empty.');
  }

  await pruneBackups(backupDir, retentionDays);

  logger.info('PostgreSQL backup completed', {
    event: 'backup.completed',
    outputPath,
    retentionDays
  });

  process.stdout.write(`${outputPath}\n`);
}

run().catch((error) => {
  logger.error('Backup command failed', {
    event: 'backup.failed',
    error: error.message
  });

  process.exitCode = 1;
});
