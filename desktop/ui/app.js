const $ = (id) => document.getElementById(id);
const still = matchMedia('(prefers-reduced-motion: reduce)');
let state = null;
let shown = '';
let speedTest = '';
let lastPhase = '';

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return node;
}

const PLACES = {
  GB: ['Europe/London', 'London'], US: ['America/New_York', 'USA'], CA: ['America/Toronto', 'Canada'],
  AU: ['Australia/Sydney', 'Australia'], DE: ['Europe/Berlin', 'Berlin'], FR: ['Europe/Paris', 'Paris'],
  NL: ['Europe/Amsterdam', 'Amsterdam'], IE: ['Europe/Dublin', 'Dublin'], AE: ['Asia/Dubai', 'Dubai'],
};
const place = () => PLACES[state.country] || PLACES.GB;
const countryName = (code) => ({ GB: 'the UK', US: 'the USA', NL: 'the Netherlands', AE: 'the UAE' }[code]
  || new Intl.DisplayNames(['en'], { type: 'region' }).of(code || 'GB'));
// Short enough for a button or a row.
const land = (code = state.country) => ({ GB: 'UK', US: 'USA', AE: 'UAE' }[code] || countryName(code).replace(/^the /, ''));
const localTime = (timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date());

// ---- Numbers ----
const megabits = (n) => (n < 0.05 ? '0' : n < 10 ? n.toFixed(1) : String(Math.round(n)));
function size(bytes) {
  if (bytes < 1e6) return `${Math.round(bytes / 1e3)} KB`;
  return bytes < 1e9 ? `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB` : `${(bytes / 1e9).toFixed(2)} GB`;
}
function duration(seconds) {
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}
function quality(ping) {
  if (ping === null) return ['Measuring', ''];
  if (ping < 220) return [`${ping} ms, good`, 'good'];
  return ping < 450 ? [`${ping} ms, fair`, 'fair'] : [`${ping} ms, slow`, 'bad'];
}

// ---- Address ----
// One line, like 51.148.100.24. The newer, longer kind takes two.
function addressLines(ip) {
  if (!ip.includes(':')) return [ip];
  const [start, end] = ip.split('::').map((part) => part.split(':').filter(Boolean));
  const groups = end ? [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end] : start;
  return [`${groups.slice(0, 4).join(':')}:`, groups.slice(4).join(':')];
}

let lastLines = [];
function figures(lines, label, kind) {
  const rolling = !still.matches && lastLines.length > 0 && String(lastLines) !== String(lines);
  const node = el('div', { className: `address ${kind}`, role: 'img', 'aria-label': label }, lines.map((line, row) =>
    el('span', { className: 'line' }, [...line].map((char, i) => {
      const before = lastLines[row]?.[i] || '';
      if (!rolling || before === char) return char;
      const roll = el('span', { className: 'roll' }, char, before && el('span', { className: 'was' }, before));
      // Each digit turns over like a counter, left to right.
      roll.animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], { duration: 520, delay: 120 + (row * 6 + i) * 32, easing: 'cubic-bezier(.2,.9,.25,1)', fill: 'backwards' });
      return roll;
    }))));
  lastLines = lines;
  // Fits any address on one line, from 1.1.1.1 to 255.255.255.255.
  if (!kind) node.style.setProperty('--size', `${Math.min(56, Math.floor(690 / lines[0].length))}px`);
  return node;
}
const address = (ip) => figures(addressLines(ip), ip, ip.includes(':') ? 'long' : '');

// ---- This laptop's own network ----
const KINDS = { wifi: 'Wi-Fi', cable: 'Cable', mobile: 'Mobile data', other: 'Network' };
function networkRows(s) {
  if (!s.network) return [];
  if (!s.network.online) return [['Network', 'No internet', { className: 'bad' }]];
  const kind = KINDS[s.network.kind];
  return [['Network', s.network.name && kind ? `${s.network.name}, ${kind}` : s.network.name || kind || 'Checking'],
    s.provider ? ['Internet from', s.provider] : null];
}

// ---- The work address, as the server's own check last saw it ----
const HEALTH = { ok: ['working', 'good'], slow: ['slow', 'fair'], country: ['wrong country', 'fair'], down: ['not working', 'bad'] };
function addressRow(s) {
  const [word, className] = HEALTH[s.health] || [];
  return [`Your ${land()} address`, word ? `${s.label}, ${word}` : s.label || 'Ready', { className: className || '' }];
}

// ---- Building blocks ----
const status = (text, kind) => el('p', { className: `status ${kind}` }, el('i', { ariaHidden: 'true' }), text);
function connectedStatus() {
  const tick = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  tick.setAttribute('viewBox', '0 0 24 24');
  tick.setAttribute('aria-hidden', 'true');
  for (const [tag, props] of [['circle', { cx: 12, cy: 12, r: 10, class: 'ring' }], ['circle', { cx: 12, cy: 12, r: 10, class: 'disc' }], ['path', { d: 'M7 12.4l3.4 3.4L17.2 9', pathLength: 1 }]]) {
    const part = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(props)) part.setAttribute(key, value);
    tick.append(part);
  }
  return el('p', { className: 'status on' }, tick, 'Connected');
}

// ---- Choosing a country ----
let choosing = '';
async function choose(code) {
  choosing = code;
  shown = '';
  render(state);
  const { error } = await act('country', code);
  choosing = '';
  shown = '';
  render(state);
  if (error) $('sheet').querySelector('.actions').before(el('p', { className: 'error', role: 'alert' }, error));
}
function countryRow(s) {
  if (s.countries?.length < 2) return null;
  const picked = choosing || s.country;
  if (s.countries.length > 3) {
    return ['Country', el('select', { ariaLabel: 'Country', disabled: Boolean(choosing), onchange: (e) => choose(e.target.value) },
      s.countries.map((code) => el('option', { value: code, selected: code === picked }, land(code))))];
  }
  return ['Country', el('span', { className: 'pick', role: 'group', ariaLabel: 'Country' }, s.countries.map((code) =>
    el('button', { type: 'button', ariaPressed: String(code === picked), disabled: Boolean(choosing), onclick: () => code !== picked && choose(code) }, land(code))))];
}

// ---- The Connect button while it works ----
// Each part fills only when that step really finished.
const STEPS = [['', 0.3], ['Switching this laptop', 0.62], ['Confirming', 0.9]];
let filled = 0;
function progressButton(s) {
  const step = !s.ip ? 0 : s.laptopState === 'confirming' ? 2 : 1;
  const text = s.laptopState === 'permission' ? 'Waiting for permission' : step ? STEPS[step][0] : `Checking your ${land()} IP`;
  const bar = el('i', { ariaHidden: 'true' });
  bar.style.width = `${filled * 100}%`;
  filled = s.laptopState === 'permission' ? 0.08 : STEPS[step][1];
  requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = `${filled * 100}%`; }));
  return el('button', { className: 'go', disabled: true }, bar, el('span', {}, text));
}
const say = (text) => el('h1', { className: 'say' }, text);
const title = (text) => { lastLines = []; return el('h1', { className: 'title' }, text); };
const note = (...parts) => el('p', {}, parts);
const facts = (...rows) => el('dl', { className: 'facts' }, rows.filter(Boolean).map(([name, value, props]) => el('div', {}, el('dt', {}, name), el('dd', props || {}, value))));
const actions = (...buttons) => el('div', { className: 'actions' }, buttons);

async function act(action, value) {
  const reply = await window.app.do(action, value);
  if (reply.state) render(reply.state);
  return reply;
}

const button = (label, className, action) => el('button', {
  className, type: 'button',
  async onclick(event) {
    const { error } = await act(action);
    if (!error) return;
    $('sheet').querySelector('.error')?.remove();
    event.target.closest('.actions').before(el('p', { className: 'error', role: 'alert' }, error));
  },
}, label);

const either = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`);
const TIMES = { month: 'a month', year: 'a year', once: 'one time' };
// Every line has to be something the app really does.
function offerBlock({ price = 0, period = '', pay = '', countries = [], recorded = false } = {}) {
  const where = either(countries.map(land)) || 'work';
  return el('section', { className: 'offer' },
    price > 0 && el('p', { className: 'price' }, el('b', {}, `$${price}`), TIMES[period] && el('span', {}, TIMES[period])),
    el('h2', {}, 'Why Node Connect'),
    el('ul', {}, [
      `The same ${where} address every time`,
      'Covers every browser and app',
      'Hides your own address if the line drops',
      'Help from your admin inside the app',
    ].map((line) => el('li', {}, line))),
    pay && el('p', {}, `To pay: ${pay}`),
    recorded && el('p', {}, 'Your admin can see website names while you are connected. ', el('button', { className: 'text', type: 'button', onclick: openPrivacy }, 'Read more')));
}

function emailForm(s) {
  const input = el('input', { id: 'email', type: 'email', value: $('email')?.value ?? s.email, placeholder: 'ali@company.com', autocomplete: 'email', spellcheck: false });
  const submit = el('button', { className: 'main', type: 'submit' }, 'Ask for access');
  const error = el('p', { className: 'error', role: 'alert', hidden: true });
  return el('form', {
    noValidate: true,
    async onsubmit(event) {
      event.preventDefault();
      const value = input.value.trim();
      const fail = (message) => {
        error.textContent = message;
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
      };
      if (!/^\S+@\S+\.\S+$/.test(value)) return fail('Enter your full email, like ali@company.com.');
      submit.disabled = true;
      submit.textContent = 'Asking';
      Scene.show('sending', 'field', ...room());
      const { error: message } = await act('register', value);
      submit.disabled = false;
      submit.textContent = 'Ask for access';
      if (message) {
        Scene.show('idle', 'field', ...room());
        fail(message);
      }
    },
  }, el('label', { htmlFor: 'email' }, 'Work email'), input, error, actions(submit));
}

const speedTiles = () => el('dl', { className: 'speeds' },
  el('div', { className: 'glass' }, el('canvas', { id: 'down-graph', ariaHidden: 'true' }), el('dt', {}, 'Download'), el('dd', {}, el('span', { id: 'down' }, 'Idle'), el('small', { hidden: true }, 'Mbps'))),
  el('div', { className: 'glass' }, el('canvas', { id: 'up-graph', ariaHidden: 'true' }), el('dt', {}, 'Upload'), el('dd', {}, el('span', { id: 'up' }, 'Idle'), el('small', { hidden: true }, 'Mbps'))));

function speedTestButton() {
  return el('button', {
    id: 'speed-test', className: 'text', type: 'button', disabled: speedTest === 'running',
    async onclick() {
      speedTest = 'running';
      drawSpeedTest();
      const { result, error } = await act('testSpeed');
      speedTest = error ? 'Failed. Try again' : `${megabits(result)} Mbps. Test again`;
      drawSpeedTest();
    },
  }, speedTest === 'running' ? 'Testing' : speedTest || 'Test now');
}
const drawSpeedTest = () => $('speed-test')?.replaceWith(speedTestButton());

// Why the laptop could not switch, and what to do about it.
const LAPTOP_PROBLEMS = {
  missing: 'Windows has to give permission again. Press Connect and choose Yes.',
  declined: 'Windows did not give permission. Press Connect again and choose Yes.',
  start: 'This laptop could not switch. Restart it and try again. If it happens again, tell your admin.',
};
const laptopClosed = (s) => ['on', 'retrying'].includes(s.laptopState);

const PROBLEMS = {
  auth: [() => `Your ${land()} address needs fixing`, 'Its sign-in stopped working. Your admin can see this and has to update it.', 'Sign-in rejected'],
  refused: [() => `Your ${land()} address is not working`, 'It is refusing connections. Your admin can see the problem.', 'Refusing'],
  unreachable: [() => `Lost the ${land()} connection`, 'You can leave this open. It reconnects by itself.', 'Not answering'],
  laptop: ['This laptop could not switch', 'It is still using your normal internet. It tries again by itself.', 'Working'],
  server: ['Can’t reach the server', 'Check your internet. This carries on by itself once you are back online.', 'Not checked'],
};

// Each screen: [what the route does, colour, what goes in the coloured area, what goes below it].
const screens = {
  starting: () => ['sending', 'field', [title('Checking your access')], []],
  welcome: (s) => ['idle', 'field', [title(`Get your ${either((s.offer?.countries || []).map(land)) || 'work'} address`)], [
    s.problem === 'removed' && note('Your admin removed this laptop. Ask again if you still need access.'), offerBlock(s.offer || {}), emailForm(s)]],
  waiting: (s) => ['sending', 'field', [say('Give your admin this code'), figures([s.code], `Code ${s.code.split('').join(' ')}`, 'code')], [
    facts(['Request', 'Sent', { className: 'good' }], ['Admin approval', s.offline ? 'You are offline' : 'Waiting', { className: s.offline ? 'bad' : 'fair' }], ['Work address', 'Comes after approval'], ['Email', s.email]),
    actions(button('Use a different email', 'other', 'signOut'))]],
  declined: (s) => ['broken', 'trouble', [title('Your request was declined')], [note('Speak to your admin. If they agree, ask again.'), facts(['Email', s.email]), actions(button('Ask again', 'main', 'signOut'))]],
  off: (s) => ['idle', 'field', [title('Your access is off')], [note('Your admin turned it off. This screen changes by itself when it is back on.'), facts(['Email', s.email], ['Access', 'Off', { className: 'bad' }])]],
  no_ip: (s) => ['sending', 'field', [title('Approved. Your address is next')], [note('Your admin still has to give you a work address. This screen changes by itself.'), facts(['Email', s.email], ['Access', 'Approved', { className: 'good' }], ['Work address', 'Waiting', { className: 'fair' }])]],
  ready: (s) => ['idle', 'field', [status('Not connected', 'idle'), ...(s.ownIp ? [say('Websites see your own address'), address(s.ownIp)] : [])], [
    s.network && speedTiles(),
    facts(...networkRows(s), countryRow(s), addressRow(s), ['Top speed', speedTestButton()]),
    s.laptopProblem ? el('p', { className: 'error', role: 'alert' }, LAPTOP_PROBLEMS[s.laptopProblem])
      : s.health === 'down' ? note('This address failed its last check. Your admin can see this. You can still try to connect.')
      : s.firstTime && note('Connect switches every browser and app. The first time, Windows asks for permission. Choose Yes.'),
    actions(button('Connect', 'main', 'connect'))]],
  connecting: (s) => ['sending', 'field', [status('Connecting', 'busy'), ...(s.ownIp ? [say(`Switching to ${countryName(s.country)}`), address(s.ownIp)] : [])], [
    s.laptopState === 'permission' ? note('Windows is asking for permission. Choose Yes in its window.') : null,
    facts(
      [`Your ${land()} address`, s.ip ? 'Working' : s.label || 'Checking', { className: s.ip ? 'good' : '' }],
      ['This laptop', s.laptopState === 'permission' ? 'Waiting for permission' : s.laptopState === 'confirming' ? 'Switched' : s.ip ? 'Switching now' : 'Next', { className: s.laptopState === 'confirming' ? 'good' : s.ip || s.laptopState === 'permission' ? 'fair' : '' }]),
    actions(progressButton(s), button('Cancel', 'other', 'disconnect'))]],
  connected: (s) => ['live', 'live', [connectedStatus(), say(`Websites see you in ${countryName(s.country)}`), s.ip && address(s.ip)].filter(Boolean), [
    speedTiles(),
    facts(
      ['Response time', 'Measuring', { id: 'ping' }],
      s.warning === 'country' ? ['Location', `Some sites may see ${countryName(s.exitCountry)}`, { className: 'fair' }] : null,
      s.offline ? ['Server', 'Not answering, retrying', { className: 'fair' }] : null,
      ['Connected', '0 sec', { id: 'session' }],
      s.warning || s.offline || s.laptopState === 'retrying' ? null : networkRows(s)[0],
      s.laptopState === 'retrying' ? ['This laptop', 'Paused, reconnecting', { className: 'fair' }] : null,
      s.warning || s.offline || s.laptopState === 'retrying' ? null : ['Top speed', speedTestButton()]), // makes room for the warnings
    actions(button('Disconnect', 'other', 'disconnect'))]],
  problem: (s) => {
    const [heading, text, status] = PROBLEMS[s.problem] || PROBLEMS.unreachable;
    return ['broken', 'trouble', [title(typeof heading === 'string' ? heading : heading())], [note(text), facts(
      ['Server', s.problem === 'server' ? 'Not answering' : 'Working', { className: s.problem === 'server' ? 'bad' : 'good' }],
      [`${land()} address`, status, { className: { server: '', laptop: 'good' }[s.problem] ?? 'bad' }],
      ['This laptop', laptopClosed(s) ? 'Paused, your address is hidden' : 'On your normal internet'], ['Next try', 'Now', { id: 'next-try' }]),
    actions(button(laptopClosed(s) ? 'Use my normal internet' : 'Stop trying', 'other', 'disconnect'),
      el('button', { className: 'other', type: 'button', onclick: openHelp }, 'Report'))]];
  },
  unconfigured: () => ['idle', 'field', [title('This copy is not set up')], [note('Ask your admin for the latest download link.')]],
};

let landing = false; // the light is coming down
let landed = false;
function render(next) {
  state = next;
  $('update').hidden = next.update !== 'ready';
  $('open-at-login').checked = next.openAtLogin;
  $('version').textContent = next.version;
  const signedIn = !['welcome', 'unconfigured'].includes(next.phase);
  $('account').textContent = signedIn ? next.email : 'Not signed in';
  $('sign-out').hidden = !signedIn;
  $('help-open').hidden = ['welcome', 'unconfigured', 'waiting', 'declined', 'starting'].includes(next.phase);
  $('privacy-open').classList.toggle('recorded', next.recorded);
  $('privacy-open').title = next.recorded ? 'Your admin can see website names while you are connected' : '';
  // It opens by itself once, so people know before their website names are seen.
  if (next.recorded && !next.privacySeen && !document.querySelector('dialog[open]')) openPrivacy();

  const phase = next.configured ? next.phase : 'unconfigured';
  // The light is still on its way. It lands first, in under a second, and then the screen changes.
  if (landing && phase === 'connected') return;
  if (phase === 'connected' && lastPhase === 'connecting' && !landed) {
    landing = true;
    const bar = document.querySelector('.go i');
    if (bar) bar.style.width = '100%';
    Scene.land().then((full) => {
      landing = false;
      landed = true;
      arrival = full ? HOLD : 0;
      render(state);
      landed = false;
      arrival = 0;
    });
    return;
  }
  document.body.classList.toggle('live', phase === 'connected');
  // Redraw only when something visible changed, so typing, focus and live numbers are never interrupted.
  const key = JSON.stringify([phase, next.code, next.ip, phase !== 'connected' && next.ownIp, next.country, next.exitCountry, next.label, next.health, next.countries, next.offer, choosing, next.problem, next.warning, next.offline, next.firstTime, next.network, next.provider, next.laptopState, next.laptopProblem]);
  if (key === shown) return;
  const hadFocus = $('sheet').contains(document.activeElement);
  shown = key;
  const same = phase === lastPhase;
  const cameFrom = lastPhase;
  if (!same) speedTest = ''; // the work address and the normal internet have different speeds
  if (phase !== 'connecting') filled = 0;
  lastPhase = phase;
  // Lines settle in only on a new screen, not each time a word changes.
  for (const id of ['top', 'sheet']) $(id).classList.toggle('settled', same);
  const old = { pane: $('sheet').querySelector('.pane')?.offsetHeight, tiles: $('sheet').querySelector('.speeds') };
  const [mode, colour, top, sheet] = screens[phase](next);
  document.body.dataset.phase = phase;
  $('top').replaceChildren(...top);
  const parts = sheet.filter(Boolean);
  const tiles = parts.filter((part) => part.className === 'speeds');
  const rest = parts.filter((part) => part.className !== 'speeds');
  $('sheet').replaceChildren(...tiles, ...(rest.length ? [el('section', { className: 'pane glass' }, rest)] : []));
  document.querySelectorAll('#top > *, #sheet .pane > :not(form, .facts), #sheet form > *, .facts > div').forEach((node, i) => node.style.setProperty('--i', i));
  labelRoute();
  if (!same && MOVING.includes(phase) && MOVING.includes(cameFrom)) morph(old, arrival);
  Scene.show(mode, colour, ...room());
  if (phase === 'connecting') Scene.progress(filled);
  if (phase === 'welcome') $('email').focus();
  else if (hadFocus) $('sheet').querySelector('.actions button:not(:disabled)')?.focus();
  tick();
}

// The glass changes size softly between these screens. After a full flight it waits for the camera.
const MOVING = ['ready', 'connecting', 'connected', 'problem'];
const HOLD = 1500;
let arrival = 0;
function morph(old, delay) {
  const pane = $('sheet').querySelector('.pane');
  if (still.matches || !old.pane || !pane) return;
  const timing = { duration: 580, delay, easing: 'cubic-bezier(.65, 0, .35, 1)', fill: 'both' };
  const tiles = $('sheet').querySelector('.speeds');
  const height = pane.offsetHeight;
  const moves = [pane.animate({ height: [`${old.pane}px`, `${height}px`] }, timing)];
  pane.classList.add('moving');
  if (cameUp(old, tiles)) {
    tiles.classList.add('moving');
    moves.push(tiles.animate({ height: ['0px', `${tiles.offsetHeight}px`], marginBottom: ['-10px', '0px'], opacity: [0, 1] }, timing));
  } else if (old.tiles && !tiles) {
    old.tiles.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
    old.tiles.classList.add('moving');
    old.tiles.setAttribute('aria-hidden', 'true');
    $('sheet').prepend(old.tiles);
    moves.push(old.tiles.animate({ height: [`${old.tiles.offsetHeight}px`, '0px'], marginBottom: ['0px', '-10px'], opacity: [1, 0] }, timing));
  }
  if (delay) setTimeout(() => pane.classList.add('shine'), delay + 380);
  let going = true;
  const follow = () => {
    if (!going) return;
    Scene.room(...room());
    requestAnimationFrame(follow);
  };
  follow();
  Promise.allSettled(moves.map((move) => move.finished)).then(() => {
    going = false;
    if (old.tiles && !tiles) old.tiles.remove();
    pane.classList.remove('moving');
    tiles?.classList.remove('moving');
    moves.forEach((move) => move.cancel());
    Scene.room(...room());
  });
}
const cameUp = (old, tiles) => tiles && !old.tiles;

// The globe goes between the words at the top and the first glass panel.
const room = () => [$('top').offsetTop + $('top').offsetHeight, $('sheet').offsetTop];
const labelRoute = () => Scene.label(['You', localTime()], [place()[1], localTime(place()[0])], state.country);

function tick() {
  if (!state) return;
  labelRoute();
  if ($('next-try')) {
    const seconds = Math.ceil((state.nextTryAt - Date.now()) / 1000);
    $('next-try').textContent = seconds > 0 ? `in ${seconds} sec` : 'Now';
  }
}

// Digits that changed roll over, like on a counter.
function rollTo(node, text) {
  const before = node.textContent;
  if (before === text) return;
  if (still.matches || /[a-z]/i.test(before + text)) { node.textContent = text; return; }
  node.replaceChildren(...[...text].map((char, i) => {
    const old = before[before.length - text.length + i] || '';
    if (old === char || char === '.') return char;
    const roll = el('span', { className: 'roll' }, char);
    roll.dataset.was = old;
    roll.animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], { duration: 420, delay: i * 30, easing: 'cubic-bezier(.3,.8,.3,1)', fill: 'backwards' });
    return roll;
  }));
}

// A large 0 looks like broken internet. After a few quiet seconds it says Idle.
const quiet = { down: 0, up: 0 };
function showSpeed(id, value) {
  const text = megabits(value);
  quiet[id] = text === '0' ? quiet[id] + 1 : 0;
  const idle = quiet[id] > 2;
  rollTo($(id), idle ? 'Idle' : text);
  $(id).nextSibling.hidden = idle;
}

window.app.onStats((stats) => {
  if (!$('down')) return;
  Scene.sample(stats.down, stats.up);
  showSpeed('down', stats.down);
  showSpeed('up', stats.up);
  if (!$('ping')) return; // before connecting there is only the speed
  const [text, className] = quality(stats.ping);
  Object.assign($('ping'), { textContent: text, className });
  $('session').textContent = `${duration(stats.seconds)}, ${size(stats.used)} used`;
});

// ---- Privacy and terms ----
const privacy = (recorded) => [
  ['Your admin can see', [
    recorded ? 'The names of websites opened while connected, like example.com, with the time and how much data they used. Kept for 14 days.'
      : 'Website names are not recorded right now. If your admin turns this on, this page opens by itself to tell you.',
    'Your email, this laptop’s name and its app version.',
    'Problem reports you send. The Help page shows everything in a report before you send it.',
    'When the app was last online, whether it is connected, its work address, its speed and how much data it used.']],
  ['Your admin cannot see', [
    'Pages, searches, messages, passwords or files.',
    'Anything you open while disconnected.',
    'The name of your Wi-Fi.']],
  ['Good to know', [
    'Connect covers every browser and app on this laptop. Disconnect for personal use.',
    'Your admin can block websites and turn your access on or off.',
    'If the connection is lost, the internet pauses until it is back or you choose your normal internet.',
    'The company that provides the work address carries this traffic. Like any internet company, it can see website names.',
    'To leave, open Settings and choose Remove this laptop. To have your records deleted, ask your admin.']],
];
function openPrivacy() {
  $('privacy-text').replaceChildren(...privacy(state.recorded || (state.phase === 'welcome' && state.offer?.recorded)).map(([heading, lines]) => el('section', {}, el('h3', {}, heading), el('ul', {}, lines.map((line) => el('li', {}, line))))));
  $('privacy').showModal();
  $('privacy-text').scrollTop = 0;
}
$('privacy-open').onclick = openPrivacy;
$('privacy-close').onclick = () => $('privacy').close();
$('privacy').onclose = () => { if (state.recorded && !state.privacySeen) act('privacySeen'); };

// ---- Help ----
let helpFacts = [];
async function openHelp() {
  const { result = [] } = await window.app.do('problemFacts');
  helpFacts = result;
  $('help-form').hidden = false;
  $('help-sent').hidden = true;
  $('help-error').hidden = true;
  $('help-facts').replaceChildren(...result.map(([name, value]) => el('div', {}, el('dt', {}, name), el('dd', {}, value))));
  $('help').showModal();
}
$('help-open').onclick = openHelp;
$('help-cancel').onclick = () => $('help').close();
$('help-done').onclick = () => $('help').close();
$('help-form').onsubmit = async (event) => {
  event.preventDefault();
  $('help-send').disabled = true;
  $('help-send').textContent = 'Sending';
  const { error } = await act('reportProblem', { note: $('help-note').value.trim(), facts: helpFacts });
  $('help-send').disabled = false;
  $('help-send').textContent = 'Send to admin';
  $('help-error').textContent = error || '';
  $('help-error').hidden = !error;
  if (error) return;
  $('help-note').value = '';
  $('help-form').hidden = true;
  $('help-sent').hidden = false;
  $('help-done').focus();
};

// Closing a page gives the focus back to its button. After a mouse click that would leave a stray outline.
let byMouse = false;
addEventListener('pointerdown', () => { byMouse = true; }, true);
addEventListener('keydown', () => { byMouse = false; }, true);
document.querySelectorAll('dialog').forEach((dialog) => dialog.addEventListener('close', () => { if (byMouse) document.activeElement?.blur(); }));

let confirming = false;
$('settings-open').onclick = () => {
  confirming = false;
  $('sign-out').textContent = 'Remove this laptop';
  $('failures').hidden = true;
  $('settings').showModal();
  window.app.do('failures').then(({ result = [] }) => {
    $('failures').hidden = !result.length;
    $('failures').querySelector('ul').replaceChildren(...result.slice(0, 5).map((f) => el('li', {}, el('b', {}, f.site), ` ${f.reason}`)));
  });
};
$('settings-close').onclick = () => $('settings').close();
$('open-at-login').onchange = (event) => act('openAtLogin', event.target.checked);
$('update').onclick = () => act('installUpdate');
$('sign-out').onclick = async () => {
  if (!confirming) {
    confirming = true;
    $('sign-out').textContent = 'Press again to remove. You will need approval to return';
    return;
  }
  $('settings').close();
  await act('signOut');
};

// The light starts where the button was pressed.
addEventListener('click', (event) => {
  const button = event.target.closest?.('.pane .main');
  if (!button || lastPhase !== 'ready') return;
  const box = button.getBoundingClientRect();
  Scene.launch(event.clientX || box.left + box.width / 2, event.clientY || box.top + box.height / 2);
}, true);

Scene.start();
setInterval(tick, 1000);
window.app.onState(render);
act('state');
