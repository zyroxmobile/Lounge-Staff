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

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (!token.startsWith('--')) {
      continue;
    }

    const separatorIndex = token.indexOf('=');

    if (separatorIndex !== -1) {
      const key = token.slice(2, separatorIndex);
      const value = token.slice(separatorIndex + 1);
      args[key] = value;
      continue;
    }

    const key = token.slice(2);
    const nextToken = argv[index + 1];

    if (!nextToken || nextToken.startsWith('--')) {
      args[key] = true;
      continue;
    }

    args[key] = nextToken;
    index += 1;
  }

  return args;
}

function ensureCommand(command) {
  const result = spawnSync(command, ['--version'], {
    encoding: 'utf8',
    stdio: 'pipe',
    shell: process.platform === 'win32'
  });

  if (result.error || result.status !== 0) {
    throw new Error(
      `${command} is required but could not be executed. Make sure PostgreSQL command-line tools are installed and available in PATH.`
    );
  }
}

async function resolveLatestBackup(backupDir) {
  const entries = await readdir(backupDir, { withFileTypes: true });

  const dumpFiles = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.dump'))
    .map((entry) => entry.name)
    .sort((left, right) => right.localeCompare(left));

  if (dumpFiles.length === 0) {
    throw new Error(`No .dump backup files found in ${backupDir}`);
  }

  return path.join(backupDir, dumpFiles[0]);
}

function runCommand(command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: 'pipe',
    shell: process.platform === 'win32'
  });

  if (result.error) {
    throw new Error(`${command} could not be executed: ${result.error.message}`);
  }

  if (result.status !== 0) {
    const details = result.stderr || result.stdout || 'Unknown error';
    throw new Error(`${command} failed with exit code ${result.status}: ${details}`);
  }

  return result.stdout;
}

async function resolveBackupPath(args, backupDir) {
  const inputPath = args.input
    ? path.resolve(String(args.input))
    : await resolveLatestBackup(backupDir);

  let fileStats;

  try {
    fileStats = await stat(inputPath);
  } catch {
    throw new Error(`Backup file does not exist or cannot be accessed: ${inputPath}`);
  }

  if (!fileStats.isFile()) {
    throw new Error(`Backup path is not a file: ${inputPath}`);
  }

  if (fileStats.size <= 0) {
    throw new Error(`Backup file is empty: ${inputPath}`);
  }

  return inputPath;
}

async function run() {
  const args = parseArgs(process.argv.slice(2));

  const backupDir = path.resolve(
    args['backup-dir'] ||
    process.env.BACKUP_DIR ||
    path.join(process.cwd(), 'backups')
  );

  const targetUrl = String(
    args['target-url'] ||
    process.env.POSTGRES_RESTORE_URL ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL ||
    ''
  ).trim();

  if (!targetUrl) {
    throw new Error(
      'Missing target database URL. Set POSTGRES_RESTORE_URL, POSTGRES_URL, or DATABASE_URL.'
    );
  }

  if (args.confirm !== true && args.confirm !== 'true') {
    throw new Error(
      'Restore requires explicit confirmation. Re-run with --confirm after checking the target database and backup file.'
    );
  }

  const dropSchema =
    args['drop-schema'] === true ||
    args['drop-schema'] === 'true';

  ensureCommand('pg_restore');

  if (dropSchema) {
    ensureCommand('psql');
  }

  const inputPath = await resolveBackupPath(args, backupDir);

  logger.warn('Starting database restore', {
    event: 'restore.start',
    inputPath,
    dropSchema
  });

  if (dropSchema) {
    logger.warn(
      'The public schema will be dropped before the restore begins.',
      { event: 'restore.drop_schema' }
    );

    runCommand('psql', [
      '--no-password',
      '--dbname',
      targetUrl,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;'
    ]);
  }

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
  ]);

  logger.info('Database restore completed', {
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
