// Runs the real service on a real Windows computer, with admin rights. Used by GitHub Actions.
// It routes this computer's own internet, so do not run it on a laptop you are working on.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { httpProxy } from '../fakes.mjs';

const require = createRequire(import.meta.url);
const { Forwarder } = require('../../desktop/src/forwarder.js');
const { Laptop } = require('../../desktop/src/laptop.js');
const { Network } = require('../../desktop/src/network.js');
const { apiUrl } = require('../../desktop/app.config.json');

const folder = join(import.meta.dirname, '..', '..', 'desktop', 'engine');
const engine = join(folder, 'node-connect-engine.exe');
const LOGIN = { username: 'team', password: 'secret' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (program, args, timeout = 40_000) => new Promise((resolve) => {
  execFile(program, args, { timeout }, (error, stdout, stderr) => resolve({ ok: !error, out: stdout.trim(), err: stderr.trim() }));
});
const curl = (...args) => run('curl.exe', ['-sS', '--max-time', '15', ...args]);
const python = (code) => run('python', ['-c', code]);
async function until(what, check, limit = 40_000) {
  const end = Date.now() + limit;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what} (${laptop.state} ${laptop.problem})`);
    await wait(100);
  }
}

// What an app that ignores every setting could try.
const TCP = (bind, host = '1.1.1.1') => `import socket
s=socket.socket(socket.AF_INET6 if ':' in '${host}' else socket.AF_INET); s.settimeout(6)
${bind ? `s.bind(('${bind}',0))` : ''}
s.connect(('${host}',443)); print(s.getsockname()[0])`;
const STUN = (bind) => `import socket,os
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.settimeout(4)
${bind ? `s.bind(('${bind}',0))` : ''}
s.sendto(b'\\x00\\x01\\x00\\x00\\x21\\x12\\xa4\\x42'+os.urandom(12),('74.125.250.129',19302)); print(len(s.recv(500)))`;

let proxy; let forwarder; let laptop; let port; let physical;
const plan = () => ({ port, direct: [new URL(apiUrl).hostname] });
const upstream = () => ({ protocol: 'http', host: '127.0.0.1', port: proxy.port, ...LOGIN });

before(async () => {
  proxy = await httpProxy(LOGIN);
  forwarder = new Forwarder();
  port = await forwarder.listen();
  forwarder.use(upstream());
  laptop = new Laptop({ folder, checkUrl: `${apiUrl}/api/ip` });
  laptop.on('change', () => console.log(`# ${new Date().toISOString().slice(17, 23)} laptop: ${laptop.state} ${laptop.problem}`));
});
after(async () => {
  laptop.turnOff();
  await forwarder.close();
  await proxy.stop();
});

test('before: this computer has normal internet, so the tests below can fail', async () => {
  const direct = await python(TCP());
  assert.ok(direct.ok, direct.err);
  physical = direct.out;
  assert.ok((await python(TCP(physical))).ok);
  console.log('# UDP works on this computer normally:', (await python(STUN())).ok);
  assert.equal(await laptop.ready(), false);
});

// Runs beside the other tests, so it also has to be right while the tunnel is up.
const readNetwork = (seconds, busy) => new Promise((resolve) => {
  const seen = [];
  const watcher = new Network({ folder });
  watcher.on('change', () => seen.push({ ...watcher.view }));
  let most = 0;
  const timer = setInterval(() => { most = Math.max(most, watcher.speed.down); }, 200);
  watcher.start();
  setTimeout(busy, 2500);
  setTimeout(() => { clearInterval(timer); watcher.stop(); resolve({ seen, most }); }, seconds * 1000);
});
const download = () => curl('-o', 'NUL', 'https://speed.cloudflare.com/__down?bytes=25000000');
let homeKind;

test('the app sees which network this computer is on, and its live speed', async () => {
  const { seen, most } = await readNetwork(9, download);
  console.log('# network:', JSON.stringify(seen.at(-1)), `${Math.round(most)} Mbps`);
  assert.ok(seen.at(-1).online && seen.at(-1).kind);
  assert.ok(most > 1, `only ${most} Mbps seen`);
  homeKind = seen.at(-1).kind;
});

test('the service installs the way the app does it, and again over itself', async () => {
  assert.equal(await laptop.install(), true);
  execFileSync(engine, ['install'], { stdio: 'inherit' });
  assert.match(execFileSync('sc.exe', ['query', 'NodeConnectEngine'], { encoding: 'utf8' }), /RUNNING/);
});

test('every program goes through the relay', async () => {
  assert.equal(await laptop.ready(), true);
  const started = Date.now();
  laptop.turnOn(plan(), (seen) => Boolean(seen.ip));
  await until('on', () => laptop.state === 'on');
  console.log(`# ready after ${Date.now() - started} ms`);
  const before = proxy.seen.length;
  const page = await curl('https://www.cloudflare.com/cdn-cgi/trace');
  assert.match(page.out, /ip=/, page.err);
  assert.ok(proxy.seen.length > before, 'curl did not go through the relay');
  assert.equal((await python(TCP())).out, '172.19.0.1');
  const windows = await run('powershell.exe', ['-NoProfile', '-Command', '(Invoke-WebRequest -UseBasicParsing https://example.com).StatusCode']);
  assert.equal(windows.out, '200', windows.err);
});

test('website lookups go through the relay too', async () => {
  const answer = await run('nslookup.exe', ['www.wikipedia.org', '8.8.8.8']);
  assert.match(answer.out, /Name:/, answer.err);
  await curl('-o', 'NUL', 'https://www.mozilla.org');
  // The proxy gets the name and looks it up itself.
  assert.ok(proxy.seen.includes('www.mozilla.org:443'), proxy.seen.slice(-5).join());
  assert.ok(await forwarder.ping() > 0);
});

test('nothing gets out around it', async () => {
  assert.equal((await python(TCP(physical))).ok, false, 'a program bound to the network card got out');
  assert.equal((await python(STUN())).ok, false, 'UDP got out');
  assert.equal((await python(STUN(physical))).ok, false, 'UDP bound to the network card got out');
  assert.equal((await python(TCP('', '2606:4700:4700::1111'))).ok, false, 'IPv6 got out');
});

test('a lost UK connection pauses the laptop, then it recovers', async () => {
  forwarder.stop();
  assert.equal((await curl('https://www.cloudflare.com/cdn-cgi/trace')).ok, false);
  assert.equal((await python(TCP(physical))).ok, false);
  // The app itself can still reach its server, or it could never recover.
  assert.ok((await fetch(`${apiUrl}/api/ip`)).ok);
  forwarder.use(upstream());
  await until('pages load again', async () => (await curl('https://www.cloudflare.com/cdn-cgi/trace')).ok);
});

test('nothing slips out while the tunnel restarts after a crash', async () => {
  const watcher = python(`import socket,time
end=time.time()+14; seen=set(); n=0
while time.time()<end:
  s=socket.socket(); s.settimeout(1)
  try: s.connect(('1.0.0.1',443)); seen.add(s.getsockname()[0]); n+=1
  except OSError: pass
  s.close(); time.sleep(.01)
print(sorted(seen), n)`);
  await wait(2000);
  execFileSync('taskkill.exe', ['/F', '/IM', 'sing-box.exe']);
  await until('retrying', () => laptop.state === 'retrying');
  await until('on', () => laptop.state === 'on');
  const { out } = await watcher;
  console.log('# addresses used during the crash:', out);
  assert.match(out, /^\['172\.19\.0\.1'\]/);
});

test('the service recovers after it is killed', async () => {
  execFileSync('taskkill.exe', ['/F', '/IM', 'node-connect-engine.exe']);
  await until('retrying', () => laptop.state === 'retrying');
  await until('on', () => laptop.state === 'on');
  assert.equal((await python(TCP())).out, '172.19.0.1');
});

test('the real network is still shown, not the tunnel', async () => {
  const { seen, most } = await readNetwork(9, download);
  assert.equal(seen.at(-1).kind, homeKind);
  assert.ok(most > 1, `only ${most} Mbps seen`);
});

test('speed through the tunnel', async () => {
  const { out, err } = await curl('-o', 'NUL', '-w', '%{speed_download}', 'https://speed.cloudflare.com/__down?bytes=25000000');
  assert.ok(Number(out) > 0, err);
  console.log(`# ${Math.round((out * 8) / 1e6)} Mbps`);
});

test('turning it off gives the normal internet back', async () => {
  laptop.turnOff();
  await until('normal internet', async () => (await python(TCP(physical))).ok);
  assert.equal((await python(TCP())).out, physical);
  assert.doesNotMatch((await run('nslookup.exe', ['www.wikipedia.org'])).out, /198\.1[89]\./);
  const before = proxy.seen.length;
  assert.ok((await curl('https://www.cloudflare.com/cdn-cgi/trace')).ok);
  assert.equal(proxy.seen.length, before);
});

test('a crashed app never leaves the laptop without internet', async () => {
  const script = join(import.meta.dirname, 'crash.tmp.cjs');
  writeFileSync(script, `const net=require('net');const p=net.connect('\\\\\\\\.\\\\pipe\\\\node-connect-engine');
    p.on('data',d=>{const t=String(d);if(t.includes('engine'))p.write(JSON.stringify({start:${JSON.stringify(plan())}})+'\\n');if(t.includes('"on"'))console.log('on')});p.on('error',e=>console.log(e.message));`);
  const app = spawn(process.execPath, [script]);
  let said = '';
  app.stdout.on('data', (d) => { said += d; });
  await until('the other app is connected', () => said.includes('on'));
  assert.equal((await python(TCP(physical))).ok, false);
  app.kill('SIGKILL');
  await until('normal internet', async () => (await python(TCP(physical))).ok, 15_000);
});

test('unusable requests are refused', async () => {
  laptop.turnOn({ port: 80, direct: [] }, () => true);
  await until('failed', () => laptop.state === 'failed');
  assert.equal(laptop.problem, 'start');
  assert.ok((await python(TCP(physical))).ok);
});

test('uninstalling removes the service', async () => {
  execFileSync(engine, ['uninstall'], { stdio: 'inherit' });
  assert.equal((await run('sc.exe', ['query', 'NodeConnectEngine'])).ok, false);
  assert.equal(await laptop.ready(), false);
  assert.ok((await python(TCP())).ok);
});
