// Sends the whole laptop through the relay, not only the work browser.
// The work is done by a Windows service, because only a program with admin rights may do it.
// Installing it asks for that permission once.
const { EventEmitter } = require('node:events');
const { execFile } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

const ENGINE = 2; // keep equal to engineVersion in engine/main.go
const PIPE = '\\\\.\\pipe\\node-connect-engine';
const TIMES = { connect: 5000, start: 45_000, retry: 2000 };

class Laptop extends EventEmitter {
  #pipe = null;
  #plan = null;
  #check = null;
  #turn = 0;
  #retry = null;
  #proven = false;

  // state: off, starting, on, retrying, failed. problem: missing, declined, start, check.
  state = 'off';
  problem = '';

  constructor({ folder = '', checkUrl, pipe = PIPE, times = {}, run = execFile }) {
    super();
    this.program = path.join(folder, 'node-connect-engine.exe');
    Object.assign(this, { checkUrl, pipe, run, times: { ...TIMES, ...times } });
  }

  #set(state, problem = '') {
    if (this.state === state && this.problem === problem) return;
    this.state = state;
    this.problem = problem;
    this.emit('change');
  }

  // Safe to call again with the same plan. A new port or address restarts the tunnel, blocked meanwhile.
  // `check` receives what a website sees from an ordinary program and decides whether that is right.
  turnOn(plan, check) {
    this.#check = check;
    const same = JSON.stringify(plan) === JSON.stringify(this.#plan);
    if (same && this.state !== 'failed' && this.state !== 'off') return;
    this.#plan = plan;
    if (!['off', 'failed'].includes(this.state)) {
      this.#pipe?.write(`${JSON.stringify({ start: plan })}\n`); // without a pipe, the next one sends it
      return;
    }
    this.#proven = false;
    this.#set('starting');
    this.#open(++this.#turn, Date.now() + this.times.connect);
  }

  // The service restores the normal internet as soon as the pipe closes.
  turnOff(problem = '') {
    this.#turn += 1;
    clearTimeout(this.#retry);
    this.#pipe?.destroy();
    this.#pipe = null;
    this.#plan = null;
    this.#set(problem ? 'failed' : 'off', problem);
  }

  // The service makes a new pipe after each visitor, so it can be away for a moment.
  #open(turn, giveUpAt) {
    const pipe = net.connect(this.pipe);
    this.#pipe = pipe;
    let text = '';
    let greeted = false;
    const late = setTimeout(() => pipe.destroy(), this.times.connect);
    pipe.setEncoding('utf8');
    pipe.on('error', () => {});
    pipe.on('data', (part) => {
      text += part;
      const lines = text.split('\n');
      text = lines.pop();
      for (const line of lines) {
        let update;
        try { update = JSON.parse(line); } catch { pipe.destroy(); return; }
        if (update.engine) {
          clearTimeout(late);
          greeted = true;
          if (update.engine !== ENGINE) return this.turnOff('missing');
          pipe.write(`${JSON.stringify({ start: this.#plan })}\n`);
        } else {
          this.#hear(turn, update);
        }
      }
      return undefined;
    });
    pipe.on('close', () => {
      clearTimeout(late);
      if (turn !== this.#turn) return;
      this.#pipe = null;
      if (greeted) this.#set('retrying'); // the service stopped by itself, and Windows starts it again
      else if (!this.#proven && Date.now() > giveUpAt) return this.turnOff('missing');
      this.#retry = setTimeout(() => this.#open(turn, giveUpAt), this.#proven ? this.times.retry : 150);
      return undefined;
    });
  }

  async #hear(turn, { state, reason }) {
    if (turn !== this.#turn) return;
    if (state === 'failed') {
      console.error('Whole laptop could not start:', reason);
      this.turnOff('start');
    } else if (state === 'starting') {
      this.#set('starting');
    } else if (state === 'retrying') {
      this.#set('retrying');
    } else if (state === 'on') {
      // "On" is only shown after an ordinary program was seen with the work address.
      const plan = this.#plan;
      const seen = await this.#look();
      if (turn !== this.#turn || plan !== this.#plan) return;
      if (seen && this.#check(seen)) {
        this.#proven = true;
        this.#set('on');
      } else if (seen || !this.#proven) {
        this.turnOff('check');
      } else {
        // It worked before, so the UK connection is down. Stay closed and look again.
        this.#set('retrying');
        this.#retry = setTimeout(() => this.#hear(turn, { state }), this.times.retry);
      }
    }
  }

  // Is the service there, and new enough?
  ready() {
    if (this.#pipe) return Promise.resolve(true);
    return new Promise((resolve) => {
      const pipe = net.connect(this.pipe);
      const done = (answer) => { pipe.destroy(); resolve(answer); };
      pipe.setTimeout(this.times.connect, () => done(false));
      pipe.on('error', () => done(false));
      pipe.on('close', () => done(false));
      pipe.once('data', (text) => {
        try { done(JSON.parse(String(text).split('\n')[0]).engine === ENGINE); } catch { done(false); }
      });
    });
  }

  #look() {
    return new Promise((resolve) => {
      this.run(this.program, ['check', this.checkUrl], { timeout: this.times.start, windowsHide: true }, (error, stdout) => {
        try { resolve(error ? null : JSON.parse(stdout)); } catch { resolve(null); }
      });
    });
  }

  // Shows the Windows permission window. Resolves to true once the service runs.
  install() {
    const script = `try { $p = Start-Process -FilePath $env:NC_ENGINE -ArgumentList install -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode }
      catch { exit 77 }`;
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    return new Promise((resolve) => {
      this.run(shell, ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, env: { ...process.env, NC_ENGINE: this.program } },
        (error) => {
          if (error) this.turnOff(error.code === 77 ? 'declined' : 'start');
          resolve(!error);
        });
    });
  }
}

module.exports = { ENGINE, Laptop };
