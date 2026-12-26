// Decides what the app is doing. It has no windows or buttons, so it can be tested on its own.
const { EventEmitter } = require('node:events');
const net = require('node:net');

const MINUTE = 60_000;
const DEFAULT_TIMES = {
  checkIn: MINUTE, // how fast "Off" in the admin panel reaches this laptop
  report: 10 * MINUTE, // websites and data used, kept together to spare the server
  waiting: 20_000, // while waiting for approval
  waitingSlow: MINUTE,
  waitingFastFor: 10 * MINUTE,
  verify: 10 * MINUTE,
  offlineGrace: 10 * MINUTE, // a longer server outage disconnects, so approval cannot be dodged
  retry: 10_000, // doubles after each failure, up to the normal check-in time
  errorCheckGap: 30_000,
};

class Controller extends EventEmitter {
  #timer = null;
  #busy = null;
  #again = false;
  #closed = false;
  #proxy = null;
  #rev = '';
  #verifiedAt = 0;
  #lastAnswer = 0;
  #waitingSince = 0;
  #failures = 0;
  #errorCheckAt = 0;
  #blockRev = '';
  #reportedAt = 0;
  #checkedAt = 0;
  #day = { up: 0, down: 0, peak: 0 }; // used since the last report
  #asking = false; // the Windows permission window is open

  constructor({ api, forwarder, laptop, relayPort, store, deviceName, version, times = {}, now = Date.now }) {
    super();
    Object.assign(this, { api, forwarder, laptop, relayPort, store, deviceName, version, now, times: { ...DEFAULT_TIMES, ...times } });
    this.wanted = store.get('wanted') === true;
    this.view = {
      phase: store.get('token') ? 'starting' : 'welcome',
      email: store.get('email') || '', code: store.get('code') || '',
      name: '', label: '', country: 'GB', ip: '', ownIp: '', connectedAt: 0, nextTryAt: 0, problem: '', warning: '', offline: false,
      laptopState: 'off', laptopProblem: '', firstTime: laptop?.isInstalled() === false, recorded: false, privacySeen: store.get('privacySeen') === true, provider: '', health: 'new', countries: [], offer: null,
    };
    laptop?.on('change', () => this.#laptopChanged());
    forwarder.onProxyError = (error) => {
      // One site failing is normal. A rejected sign-in or dead proxy affects every site.
      const recent = this.now() - this.#errorCheckAt < this.times.errorCheckGap;
      if (this.view.phase === 'connected' && error.code !== 'refused' && !recent) {
        this.#errorCheckAt = this.now();
        this.#verifiedAt = 0;
        this.#soon();
      }
    };
  }

  start() {
    if (this.store.get('token')) this.#soon();
    else this.#loadOffer();
  }

  // The price and what people get, for someone who has no access yet. It works without, too.
  async #loadOffer() {
    const offer = await this.api.offer().catch(() => null);
    if (offer && !this.#closed && this.view.phase === 'welcome') this.#set({ offer });
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.laptop?.turnOff();
    this.forwarder.stop();
  }

  // Called when the app quits, so the last websites and data used still arrive.
  async leave() {
    const token = this.store.get('token');
    const report = token && this.#makeReport(this.forwarder.usage(), this.#day.peak);
    if (!report) return;
    const limit = new Promise((resolve) => { setTimeout(resolve, 2000).unref(); });
    await Promise.race([limit, this.api.checkIn(token, { connected: false, version: this.version, report, ...this.forwarder.usage() }).catch(() => {})]);
  }

  // ---- Whole laptop ----

  // On other systems, where developers run the app, there is only the relay.
  #laptopUp() {
    return !this.laptop || ['on', 'retrying'].includes(this.laptop.state);
  }

  #laptopChanged() {
    const { state, problem } = this.laptop;
    Object.assign(this.view, { laptopState: state, laptopProblem: problem });
    if (state === 'on' && this.view.phase === 'connecting' && this.view.ip) {
      this.#set({ phase: 'connected', connectedAt: this.now() });
      this.#soon(); // tell the admin panel straight away
    } else if (state === 'failed' && (this.wanted || this.#asking)) {
      this.#laptopFailed(problem);
    } else {
      this.emit('change', this.view);
    }
  }

  #laptopFailed(problem) {
    this.#asking = false;
    this.#stopTraffic();
    if (problem === 'check') {
      // Usually a slow moment on the line, so try again.
      this.#set({ phase: 'problem', problem: 'laptop' });
      this.#schedule(this.#retryDelay());
      return;
    }
    // Trying again needs the person at the keyboard.
    this.wanted = false;
    this.store.set({ wanted: false });
    this.#set({ phase: 'ready', problem: '', warning: '' });
  }

  // Starts once the UK connection is proven, and then stays on through any trouble, so the
  // laptop's own address never slips out. Only a decision, by the user or the admin, ends it.
  #syncLaptop() {
    if (!this.laptop || this.#closed) return;
    const { phase, ip } = this.view;
    if (!this.wanted || !['starting', 'connecting', 'connected', 'problem'].includes(phase)) {
      if (!['off', 'failed'].includes(this.laptop.state)) this.laptop.turnOff();
    } else if (ip && phase !== 'problem') {
      const names = [new URL(this.api.ipUrl).hostname, this.#proxy?.host, this.store.get('gateway')?.host];
      const direct = [...new Set(names.filter((name) => name && !net.isIP(name)))];
      this.laptop.turnOn({ port: this.relayPort, direct }, (seen) => seen.ip === this.view.ip
        || (seen.country === this.view.exitCountry && seen.ip !== this.view.ownIp));
    }
  }

  // The app itself always uses the normal internet, so this is right while connected too.
  networkChanged() {
    this.#set({ ownIp: '', provider: '' });
    return this.#findOwnIp();
  }

  // Shown before connecting, so people can see what changes. It is never stored.
  async #findOwnIp() {
    const { ip, provider } = await this.api.own().catch(() => ({ ip: '', provider: '' }));
    if (!this.#closed && (ip !== this.view.ownIp || provider !== this.view.provider)) this.#set({ ownIp: ip, provider });
  }

  #set(patch) {
    Object.assign(this.view, patch);
    this.#syncLaptop();
    this.emit('change', this.view);
  }

  async register(email) {
    const reply = await this.api.register({ email, deviceName: this.deviceName, version: this.version });
    this.store.set({ token: reply.token, email: email.trim().toLowerCase(), code: reply.code, wanted: false });
    this.wanted = false;
    this.#waitingSince = this.now();
    this.#set({ phase: 'waiting', email: this.store.get('email'), code: reply.code, offline: false });
    this.#schedule(this.times.waiting);
  }

  // Everything on the laptop uses the UK address. That needs Windows permission, the first time only.
  async connect() {
    if (this.#asking) return undefined;
    this.#set({ phase: 'connecting', problem: '', warning: '', laptopProblem: '' });
    if (this.laptop) {
      this.#asking = true;
      if (!await this.laptop.ready() && this.#asking) {
        this.#set({ laptopState: 'permission' });
        await this.laptop.install(); // a refusal ends the asking, in #laptopFailed
      }
      if (!this.#asking || this.#closed) return undefined;
      this.#asking = false;
      Object.assign(this.view, { laptopState: this.laptop.state, firstTime: false });
    }
    this.wanted = true;
    this.store.set({ wanted: true });
    this.#verifiedAt = 0;
    this.#failures = 0;
    return this.#soon();
  }

  disconnect() {
    this.#asking = false;
    this.wanted = false;
    this.store.set({ wanted: false });
    this.#stopTraffic();
    this.#set({ phase: 'ready', problem: '', warning: '' });
    return this.#soon();
  }

  async signOut() {
    const token = this.store.get('token');
    this.#forget();
    if (token) await this.api.forget(token).catch(() => {});
  }

  #forget() {
    clearTimeout(this.#timer);
    this.#asking = false;
    this.wanted = false;
    this.#stopTraffic();
    this.#proxy = null;
    this.#rev = '';
    this.forwarder.sites.take();
    this.#blockRev = '';
    this.store.set({ token: '', code: '', wanted: false, gateway: null, toldRecorded: false, privacySeen: false });
    Object.assign(this.view, { recorded: false, privacySeen: false });
    this.#set({ phase: 'welcome', name: '', label: '', code: '', problem: '', warning: '', offline: false });
    this.#loadOffer();
  }

  #stopTraffic() {
    this.forwarder.stop();
    this.#verifiedAt = 0;
    Object.assign(this.view, { ip: '', connectedAt: 0 });
  }

  #retryDelay() {
    return Math.min(this.times.retry * 2 ** this.#failures++, this.times.checkIn);
  }

  #schedule(delay) {
    clearTimeout(this.#timer);
    if (this.#closed) return;
    this.#timer = setTimeout(() => this.#soon(), delay);
    if (this.view.phase === 'problem') this.#set({ nextTryAt: this.now() + delay });
  }

  // Runs one check at a time. A request made during a check runs straight after it.
  #soon() {
    if (this.#busy) {
      this.#again = true;
      return this.#busy;
    }
    clearTimeout(this.#timer);
    this.#busy = (async () => {
      let delay;
      do {
        this.#again = false;
        delay = await this.#check();
      } while (this.#again && !this.#closed);
      return delay;
    })().then((delay) => {
      this.#busy = null;
      if (this.store.get('token')) this.#schedule(delay);
    });
    return this.#busy;
  }

  async #check() {
    const token = this.store.get('token');
    if (!token || this.#closed) return this.times.checkIn;
    const usage = this.forwarder.usage();
    const seconds = Math.max(10, (this.now() - this.#checkedAt) / 1000);
    const peak = this.#checkedAt ? Math.max(this.#day.peak, ((usage.up + usage.down) * 8) / seconds) : 0;
    const report = this.now() - this.#reportedAt >= this.times.report || !this.wanted ? this.#makeReport(usage, peak) : null;
    let reply;
    try {
      reply = await this.api.checkIn(token, {
        connected: this.view.phase === 'connected',
        version: this.version,
        rev: this.#rev,
        exitIp: this.view.ip,
        exitCountry: this.view.exitCountry || '',
        problem: this.view.problem || this.view.warning,
        blockRev: this.#blockRev,
        ...(report && { report }),
        ...usage,
      });
    } catch (error) {
      if (report) this.forwarder.sites.restore(report.sites);
      if (this.store.get('token') !== token) return this.times.checkIn;
      if (error.status === 401) {
        this.#forget();
        this.#set({ problem: 'removed' });
        return this.times.checkIn;
      }
      return this.#serverSilent();
    }
    if (this.store.get('token') !== token || this.#closed) return this.times.checkIn;

    this.forwarder.clearUsage(usage);
    this.#checkedAt = this.now();
    if (report) this.#reportedAt = this.now();
    this.#day = report ? { up: 0, down: 0, peak: 0 } : { up: this.#day.up + usage.up, down: this.#day.down + usage.down, peak };
    this.#lastAnswer = this.now();
    if (this.view.offline) this.#failures = 0;
    this.view.offline = false;
    if (reply.name) this.view.name = reply.name;
    return this.#apply(reply);
  }

  // Nothing to tell means no report.
  #makeReport(usage, peak) {
    const [up, down] = [this.#day.up + usage.up, this.#day.down + usage.down];
    const sites = this.forwarder.sites.take();
    if (!up && !down && !Object.keys(sites).length) return null;
    const date = new Date(this.now());
    const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    return { day, up, down, peak: Math.round(peak), sites };
  }

  // The app always tells people when website names are recorded, and tells them again if it was turned off and on.
  #applyRules(reply) {
    if (reply.blocks) {
      this.forwarder.setBlocks(reply.blocks);
      this.#blockRev = reply.blockRev;
    }
    const recorded = reply.record === true;
    this.forwarder.recording = recorded;
    this.view.recorded = recorded;
    if (recorded && !this.store.get('toldRecorded')) this.emit('recorded');
    if (recorded !== (this.store.get('toldRecorded') === true)) {
      this.view.privacySeen = false;
      this.store.set({ toldRecorded: recorded, privacySeen: false });
    }
  }

  // The server remembers the choice and gives this person their own IP in that country.
  async chooseCountry(country) {
    if (this.view.phase !== 'ready' || this.#asking) throw new Error('Disconnect first, then choose another country.');
    await this.api.country(this.store.get('token'), { country });
    await this.#soon();
  }

  async reportProblem(note, facts) {
    const token = this.store.get('token');
    if (!token) throw new Error('Ask for access first.');
    await this.api.report(token, { note, facts }).catch((error) => {
      throw error.status === 404 ? new Error('Your admin has to update the server before reports work.') : error;
    });
  }

  seePrivacy() {
    this.store.set({ privacySeen: true });
    this.#set({ privacySeen: true });
  }

  #serverSilent() {
    const connected = this.view.phase === 'connected';
    if (connected && this.now() - this.#lastAnswer < this.times.offlineGrace) {
      this.#set({ offline: true });
      return this.#retryDelay();
    }
    if (connected || this.view.phase === 'connecting') this.#stopTraffic();
    if (this.view.phase === 'waiting') this.#set({ offline: true });
    else this.#set({ phase: 'problem', problem: 'server', offline: true });
    return this.#retryDelay();
  }

  async #apply(reply) {
    if (reply.status !== 'on') {
      this.#asking = false;
      const phase = { pending: 'waiting', rejected: 'declined', off: 'off', no_ip: 'no_ip' }[reply.status] || 'off';
      this.#stopTraffic();
      this.#proxy = null;
      this.#rev = '';
      if (phase === 'waiting') this.#waitingSince ||= this.now();
      this.#set({ phase, code: reply.code || this.view.code, problem: '', warning: '' });
      const fast = phase === 'waiting' && this.now() - this.#waitingSince < this.times.waitingFastFor;
      return fast ? this.times.waiting : this.times.waitingSlow;
    }

    this.#applyRules(reply);
    const wasWaiting = this.view.phase === 'waiting';
    Object.assign(this.view, { label: reply.label, country: reply.country, health: reply.health || 'new', countries: reply.countries || [] });
    if ('gateway' in reply) this.store.set({ gateway: reply.gateway }); // kept as the backup address
    const proxy = reply.gateway?.on ? { protocol: 'gateway', ...reply.gateway, token: this.store.get('token') } : reply.proxy;
    if (proxy) {
      this.#proxy = proxy;
      this.#rev = reply.rev;
      this.#verifiedAt = 0;
    }
    if (wasWaiting) this.emit('approved');

    if (!this.wanted) {
      if (!this.view.ownIp) this.#findOwnIp();
      if (!this.#asking) this.#set({ phase: 'ready', problem: '', warning: '' });
      return this.times.checkIn;
    }
    if (this.#verifiedAt && this.now() - this.#verifiedAt < this.times.verify) {
      this.#set({});
      return this.times.checkIn;
    }
    return this.#verify();
  }

  // "Connected" is only shown after a real page has loaded through the proxy, and the laptop uses it.
  async #verify() {
    const proxy = this.#proxy;
    const lastProblem = this.view.problem;
    const switching = this.view.phase !== 'connected' || !this.view.ip;
    if (switching) this.#set({ phase: 'connecting', problem: '' });
    try {
      const seen = await this.forwarder.lookThrough(this.api.ipUrl, proxy);
      if (!this.wanted || this.#proxy !== proxy || this.#closed) return this.times.checkIn;
      if (switching || this.activeProxy !== proxy) this.forwarder.use(proxy);
      this.activeProxy = proxy;
      this.#failures = 0;
      const news = this.view.phase !== 'connected' && this.#laptopUp();
      this.#verifiedAt = this.now();
      this.#set({
        phase: this.#laptopUp() ? 'connected' : 'connecting',
        ip: seen.ip,
        exitCountry: seen.country,
        connectedAt: this.#laptopUp() ? this.view.connectedAt || this.now() : 0,
        problem: '',
        warning: seen.country && seen.country !== this.view.country ? 'country' : '',
      });
      if (news) this.#again = true; // tell the admin panel straight away
      return this.times.checkIn;
    } catch (error) {
      if (!this.wanted || this.#closed) return this.times.checkIn;
      const news = lastProblem !== error.code;
      this.#stopTraffic();
      this.activeProxy = null;
      this.#set({ phase: 'problem', problem: error.code || 'unreachable' });
      if (news) this.#again = true;
      return this.#retryDelay();
    }
  }
}

module.exports = { Controller };
