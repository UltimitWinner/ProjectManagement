import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const signalServerPath = path.join(projectRoot, 'scripts', 'local-signaling-server.js');
const wranglerPath = path.join(projectRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const children = [];
let stopping = false;

function stopChildren(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exitCode = exitCode;
}

function startChild(script, args, env = process.env) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd: projectRoot,
    env,
    stdio: 'inherit',
    windowsHide: true
  });
  children.push(child);
  child.once('error', error => {
    process.stderr.write(`Could not start ${path.basename(script)}: ${error.message}\n`);
    stopChildren(1);
  });
  child.once('exit', (code, signal) => {
    if (!stopping) stopChildren(code ?? (signal ? 1 : 0));
  });
  return child;
}

process.on('SIGINT', () => stopChildren(0));
process.on('SIGTERM', () => stopChildren(0));

process.stdout.write('[local-beta] Starting local WebRTC signaling at ws://127.0.0.1:4444\n');
startChild(signalServerPath, [], { ...process.env, PORT: '4444' });
startChild(wranglerPath, [
  'dev',
  '--local',
  '--persist-to',
  '.wrangler/beta-state',
  '--port',
  '8787'
]);
