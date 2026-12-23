// Which network this laptop is on, and how much goes through it right now.
// The name stays on this laptop. It is never sent to the admin.
const { EventEmitter } = require('node:events');
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');

const RETRY = 5000;
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');

// Windows calls most cable networks "Network" or "Network 2", which tells people nothing.
const isPlainName = (name) => /^(network|unidentified network|identifying\.*)( ?\d+)?$/i.test(name);

class Network extends EventEmitter {
  #child = null;
  #timer = null;
  #last = null;
  #wanted = false;
  #id = null;

  view = { online: true, kind: '', name: '' };
  speed = { down: 0, up: 0 };

  constructor({ folder = '', run = execFile, start = spawn, now = Date.now }) {
    super();
    Object.assign(this, { program: path.join(folder, 'node-connect-engine.exe'), run, begin: start, now });
  }

  start() {
    if (this.#wanted) return;
    this.#wanted = true;
    this.#open();
  }

  stop() {
    this.#wanted = false;
    clearTimeout(this.#timer);
    this.#child?.stdin.end();
    this.#child = null;
    this.#last = null;
    this.speed = { down: 0, up: 0 };
  }

  #open() {
    const child = this.begin(this.program, ['network'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.#child = child;
    let text = '';
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (part) => {
      if (child !== this.#child) return;
      text += part;
      const lines = text.split('\n');
      text = lines.pop();
      for (const line of lines) {
        try { this.#read(JSON.parse(line)); } catch { /* a broken line is skipped */ }
      }
    });
    const again = () => {
      if (child !== this.#child || !this.#wanted) return;
      this.#child = null;
      this.#timer = setTimeout(() => this.#open(), RETRY);
    };
    child.once('error', again);
    child.once('close', again);
  }

  #read(now) {
    const time = this.now();
    const before = this.#last;
    this.#last = { ...now, time };
    const same = before?.id === now.id && before.index === now.index && now.down >= before.down && now.up >= before.up;
    const seconds = same ? Math.max(0.2, (time - before.time) / 1000) : 1;
    const rate = (key) => (same ? ((now[key] - before[key]) * 8) / seconds / 1e6 : 0);
    this.speed = { down: rate('down'), up: rate('up') };
    const id = now.id && `${now.id}/${now.index}`;
    if (id === this.#id) return;
    this.#id = id;
    this.view = { online: Boolean(now.id), kind: now.kind || '', name: '' };
    this.emit('change');
    if (now.id) this.#findName(id, now.index);
  }

  // Windows can still be identifying a new network, so ask again a few times.
  async #findName(id, index, tries = 4) {
    const name = await new Promise((resolve) => {
      this.run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-NetConnectionProfile -InterfaceIndex ${Number(index)} | Select-Object -First 1).Name`],
      { windowsHide: true, timeout: 15_000 }, (error, stdout) => resolve(error ? '' : String(stdout).trim().slice(0, 60)));
    });
    if (id !== this.#id) return;
    if (name && !isPlainName(name)) {
      this.view = { ...this.view, name };
      this.emit('change');
    } else if (tries > 1 && this.#wanted) {
      setTimeout(() => this.#findName(id, index, tries - 1), 3000).unref();
    }
  }
}

module.exports = { Network, isPlainName };
