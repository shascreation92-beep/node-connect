// One-time setup: creates the free database, puts the server online and prints the admin key.
// Safe to run again: it keeps existing keys. Use "npm run setup -- --new-admin-key" to replace a lost key.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wranglerBin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const configPath = join(root, 'wrangler.jsonc');
const appConfigPath = join(root, '..', 'desktop', 'app.config.json');
const temp = mkdtempSync(join(tmpdir(), 'worknode-'));

function wrangler(args, { capture = false, env = {} } = {}) {
  const result = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: root,
    stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit',
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`This step failed: wrangler ${args.join(' ')}`);
  return result.stdout;
}

const parseJson = (out) => JSON.parse(out.slice(out.search(/[[{]/)));

try {
  if (!existsSync(wranglerBin)) throw new Error('Run "npm install" in the server folder first.');

  console.log('\n1 of 5  Sign in to Cloudflare');
  const who = spawnSync(process.execPath, [wranglerBin, 'whoami'], { cwd: root, encoding: 'utf8' });
  if (who.status !== 0 || /not authenticated/i.test(who.stdout + who.stderr)) wrangler(['login']);

  console.log('\n2 of 5  Create the database');
  const findDb = () => parseJson(wrangler(['d1', 'list', '--json'], { capture: true })).find((d) => d.name === 'node-connect');
  let db = findDb();
  if (!db) {
    wrangler(['d1', 'create', 'node-connect'], { capture: true });
    db = findDb();
  }
  if (!db) throw new Error('Cloudflare did not list the new database. Run setup again.');
  writeFileSync(configPath, readFileSync(configPath, 'utf8').replace(/("database_id":\s*")[^"]*"/, `$1${db.uuid}"`));
  wrangler(['d1', 'migrations', 'apply', 'DB', '--remote']);

  console.log('\n3 of 5  Put the server online');
  const outputFile = join(temp, 'deploy.ndjson');
  wrangler(['deploy'], { env: { WRANGLER_OUTPUT_FILE_PATH: outputFile } });
  const deploy = readFileSync(outputFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.type === 'deploy');
  const target = deploy?.targets?.find((t) => t.includes('.workers.dev'));
  if (!target) throw new Error('The server is online, but its address was not found. Look for a workers.dev address above.');
  const url = target.startsWith('http') ? target : `https://${target}`;

  console.log('\n4 of 5  Create the keys');
  const existing = parseJson(wrangler(['secret', 'list', '--format', 'json'], { capture: true })).map((s) => s.name);
  const secrets = {};
  if (!existing.includes('APP_SECRET')) secrets.APP_SECRET = randomBytes(32).toString('base64url');
  if (!existing.includes('ADMIN_KEY') || process.argv.includes('--new-admin-key')) secrets.ADMIN_KEY = randomBytes(24).toString('base64url');
  if (Object.keys(secrets).length) {
    const file = join(temp, 'secrets.json');
    writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
    wrangler(['secret', 'bulk', file]);
  }

  console.log('\n5 of 5  Connect the Windows app to this server');
  writeFileSync(appConfigPath, `${JSON.stringify({ apiUrl: url }, null, 2)}\n`);

  console.log(`\nDone.\n\n  Admin panel:  ${url}`);
  if (secrets.ADMIN_KEY) console.log(`  Admin key:    ${secrets.ADMIN_KEY}\n\nSave the key in a password manager now. It is shown only once.\n`);
  else console.log('  Admin key:    unchanged. Lost it? Run: npm run setup -- --new-admin-key\n');
} catch (error) {
  console.error(`\nSetup stopped. ${error.message}\n`);
  process.exitCode = 1;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
