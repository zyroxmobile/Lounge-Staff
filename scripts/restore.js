import { spawnSync } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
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

function resolveDatabaseUrl(args) {
  const configuredUrl = String(
    args['target-url'] ||
    process.env.POSTGRES_RESTORE_URL ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL ||
    ''
  ).trim();

  if (configuredUrl) {
    let parsed;

    try {
      parsed = new URL(configuredUrl);
    } catch {
      throw new Error('The configured restore database URL is invalid.');
    }

    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
      throw new Error('The restore database URL must use PostgreSQL.');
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

async function resolveBackupPath(args, backupDir) {
  if (args.input) {
    const suppliedPath = path.resolve(String(args.input));
    const fileStats = await stat(suppliedPath).catch(() => null);

    if (!fileStats?.isFile() || fileStats.size <= 0) {
      throw new Error(`Backup file is missing, invalid or empty: ${suppliedPath}`);
    }

    return suppliedPath;
  }

  const entries = await readdir(backupDir, { withFileTypes: true });

  const candidates = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.dump')) continue;

    const fullPath = path.join(backupDir, entry.name);
    const fileStats = await stat(fullPath);

    if (fileStats.size > 0) {
      candidates.push({
        path: fullPath,
        modified: fileStats.mtimeMs
      });
    }
  }

  candidates.sort((a, b) => b.modified - a.modified);

  if (!candidates.length) {
    throw new Error(`No valid .dump backup files found in ${backupDir}`);
  }

  return candidates[0].path;
}

async function run() {
  const args = parseArgs(process.argv.slice(2));

  if (args.confirm !== true && args.confirm !== 'true') {
    throw new Error(
      'Restore requires explicit confirmation. Review the target database and backup before using --confirm.'
    );
  }

  const targetUrl = resolveDatabaseUrl(args);
  const env = {
    ...process.env,
    PGSSLMODE: resolveSslMode(targetUrl)
  };

  const backupDir = path.resolve(
    args['backup-dir'] || process.env.BACKUP_DIR || path.join(process.cwd(), 'backups')
  );

  const inputPath = await resolveBackupPath(args, backupDir);

  runCommand('pg_restore', ['--version'], env);

  const dropSchema = args['drop-schema'] === true || args['drop-schema'] === 'true';

  if (dropSchema) {
    runCommand('psql', ['--version'], env);

    logger.warn('Dropping the public schema before restore', {
      event: 'restore.drop_schema'
    });

    runCommand('psql', [
      '--no-password',
      '--dbname',
      targetUrl,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;'
    ], env);
  }

  logger.warn('Starting PostgreSQL restore', {
    event: 'restore.start',
    inputPath,
    dropSchema
  });

  runCommand('pg_restore', [
    '--exit-on-error',
    '--clean',
    '--if-exists',
    '--no-owner',
    '--no-privileges',
    '--no-password',
    '--dbname',
    targetUrl,
    inputPath
  ], env);

  logger.info('PostgreSQL restore completed', {
    event: 'restore.completed',
    inputPath
  });

  process.stdout.write(`Restore completed successfully from: ${inputPath}\n`);
}

run().catch((error) => {
  logger.error('Restore command failed', {
    event: 'restore.failed',
    error: error.message
  });

  process.exitCode = 1;
});
