import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wranglerCli = resolve(projectRoot, 'node_modules/wrangler/bin/wrangler.js');
const localDbArgs = ['--local', '--persist-to', '.wrangler/beta-state'];
const migrationsArgs = ['d1', 'migrations', 'apply', 'pm_db', ...localDbArgs, '--force'];

function runWrangler(args) {
  return spawnSync(process.execPath, [wranglerCli, ...args], { cwd: projectRoot, encoding: 'utf8' });
}

let result = runWrangler(migrationsArgs);
if (result.status !== 0) {
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  // Migration 0014 indexes a folder ordering column that was added by runtime
  // initialization in older deployments but is absent from the original schema.
  if (!output.includes('no such column: sort_order')) {
    process.stderr.write(output);
    process.exit(result.status || 1);
  }
  result = runWrangler(['d1', 'execute', 'pm_db', ...localDbArgs, '--command',
    'ALTER TABLE folders ADD COLUMN sort_order INTEGER DEFAULT NULL;']);
  if (result.status !== 0 && !`${result.stdout || ''}\n${result.stderr || ''}`.includes('duplicate column name: sort_order')) {
    process.stderr.write(`${result.stdout || ''}\n${result.stderr || ''}`);
    process.exit(result.status || 1);
  }
  result = runWrangler(migrationsArgs);
}

if (result.status !== 0) {
  process.stderr.write(`${result.stdout || ''}\n${result.stderr || ''}`);
  process.exit(result.status || 1);
}
process.stdout.write('Local beta database migrations are ready.\n');
