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
  GB: ['Europe/London', 'London'], US: ['America/New_York', 'New York'], CA: ['America/Toronto', 'Toronto'],
  AU: ['Australia/Sydney', 'Sydney'], DE: ['Europe/Berlin', 'Berlin'], FR: ['Europe/Paris', 'Paris'],
  NL: ['Europe/Amsterdam', 'Amsterdam'], IE: ['Europe/Dublin', 'Dublin'], AE: ['Asia/Dubai', 'Dubai'],
};
const place = () => PLACES[state.country] || PLACES.GB;
const countryName = (code) => ({ GB: 'the UK', US: 'the US', NL: 'the Netherlands', AE: 'the UAE' }[code]
  || new Intl.DisplayNames(['en'], { type: 'region' }).of(code || 'GB'));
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
const SHORT = [[/pakistan telecom/i, 'PTCL'], [/nayatel/i, 'Nayatel'], [/transworld/i, 'Transworld'], [/storm\s?fiber|cyber internet/i, 'StormFiber'], [/pmcl|jazz|mobilink|pakistan mobile/i, 'Jazz'], [/telenor/i, 'Telenor'], [/zong|cmpak/i, 'Zong'], [/ufone/i, 'Ufone'], [/wateen/i, 'Wateen'], [/special communication/i, 'SCO']];
// Registered company names are long. People know the short one.
const providerName = (name) => SHORT.find(([pattern]) => pattern.test(name))?.[1]
  || name.replace(/[,\s]*(\(?(pvt|private)\.?\)?|ltd\.?|limited|inc\.?|llc|plc|corporation|company)\b[.)]*/gi, '').trim().slice(0, 28);
function networkRows(s) {
  if (!s.network) return [];
  if (!s.network.online) return [['Network', 'No internet', { className: 'bad' }]];
  const kind = KINDS[s.network.kind];
  return [['Network', s.network.name && kind ? `${s.network.name}, ${kind}` : s.network.name || kind || 'Checking'],
    s.provider ? ['Internet from', providerName(s.provider)] : null];
}

// ---- Building blocks ----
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

function emailForm(s) {
  const input = el('input', { id: 'email', type: 'email', value: s.email, placeholder: 'ali@company.com', autocomplete: 'email', spellcheck: false });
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
  el('div', { className: 'glass' }, el('canvas', { id: 'down-graph', ariaHidden: 'true' }), el('dt', {}, 'Download'), el('dd', {}, el('span', { id: 'down' }, '0'), el('small', {}, 'Mbps'))),
  el('div', { className: 'glass' }, el('canvas', { id: 'up-graph', ariaHidden: 'true' }), el('dt', {}, 'Upload'), el('dd', {}, el('span', { id: 'up' }, '0'), el('small', {}, 'Mbps'))));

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
  auth: ['Your UK address needs fixing', 'Its sign-in stopped working. Your admin can see this and has to update it.', 'Sign-in rejected'],
  refused: ['Your UK address is not working', 'It is refusing connections. Your admin can see the problem.', 'Refusing'],
  unreachable: ['Lost the UK connection', 'You can leave this open. It reconnects by itself.', 'Not answering'],
  laptop: ['This laptop could not switch', 'It is still using your normal internet. It tries again by itself.', 'Working'],
  server: ['Can’t reach the server', 'Check your internet. This carries on by itself once you are back online.', 'Not checked'],
};

// Each screen: [what the route does, colour, what goes in the coloured area, what goes below it].
const screens = {
  starting: () => ['sending', 'field', [title('Checking your access')], []],
  welcome: (s) => ['idle', 'field', [title('Get your UK work address')], [
    note(s.problem === 'removed' ? 'Your admin removed this laptop. Ask again if you still need access.' : 'Your admin approves this laptop. There is no password.'), emailForm(s)]],
  waiting: (s) => ['sending', 'field', [say('Give your admin this code'), figures([s.code], `Code ${s.code.split('').join(' ')}`, 'code')], [
    facts(['Request', 'Sent', { className: 'good' }], ['Admin approval', s.offline ? 'You are offline' : 'Waiting', { className: s.offline ? 'bad' : 'fair' }], ['UK address', 'Comes after approval'], ['Email', s.email]),
    actions(button('Use a different email', 'other', 'signOut'))]],
  declined: (s) => ['broken', 'trouble', [title('Your request was declined')], [note('Speak to your admin. If they agree, ask again.'), facts(['Email', s.email]), actions(button('Ask again', 'main', 'signOut'))]],
  off: (s) => ['idle', 'field', [title('Your access is off')], [note('Your admin turned it off. This screen changes by itself when it is back on.'), facts(['Email', s.email], ['Access', 'Off', { className: 'bad' }])]],
  no_ip: (s) => ['sending', 'field', [title('Approved. Your address is next')], [note('Your admin still has to give you a UK address. This screen changes by itself.'), facts(['Email', s.email], ['Access', 'Approved', { className: 'good' }], ['UK address', 'Waiting', { className: 'fair' }])]],
  ready: (s) => ['idle', 'field', s.ownIp ? [say('Websites see your own address'), address(s.ownIp)] : [title('Not connected')], [
    s.network && speedTiles(),
    facts(...networkRows(s), ['Your UK address', s.label || 'Ready'], ['Top speed', speedTestButton()]),
    s.laptopProblem ? el('p', { className: 'error', role: 'alert' }, LAPTOP_PROBLEMS[s.laptopProblem])
      : s.firstTime && note('Connect switches every browser and app. The first time, Windows asks for permission. Choose Yes.'),
    actions(button('Connect', 'main', 'connect'))]],
  connecting: (s) => ['sending', 'field', s.ownIp ? [say(`Switching to ${countryName(s.country)}`), address(s.ownIp)] : [title('Connecting')], [
    s.laptopState === 'permission' ? note('Windows is asking for permission. Choose Yes in its window.') : null,
    facts(
      ['Your UK address', s.ip ? 'Working' : s.label || 'Checking', { className: s.ip ? 'good' : '' }],
      ['This laptop', s.laptopState === 'permission' ? 'Waiting for permission' : s.ip ? 'Switching now' : 'Next', { className: s.ip || s.laptopState === 'permission' ? 'fair' : '' }]),
    actions(el('button', { className: 'main', disabled: true }, 'Connecting'), button('Cancel', 'other', 'disconnect'))]],
  connected: (s) => ['live', 'live', [say(`This laptop is seen in ${countryName(s.country)}`), s.ip ? address(s.ip) : title('Connected')], [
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
    return ['broken', 'trouble', [title(heading)], [note(text), facts(
      ['Server', s.problem === 'server' ? 'Not answering' : 'Working', { className: s.problem === 'server' ? 'bad' : 'good' }],
      ['UK address', status, { className: { server: '', laptop: 'good' }[s.problem] ?? 'bad' }],
      ['This laptop', laptopClosed(s) ? 'Paused, your address is hidden' : 'On your normal internet'], ['Next try', 'Now', { id: 'next-try' }]),
    actions(button(laptopClosed(s) ? 'Use my normal internet' : 'Stop trying', 'other', 'disconnect'))]];
  },
  unconfigured: () => ['idle', 'field', [title('This copy is not set up')], [note('Ask your admin for the latest download link.')]],
};

function render(next) {
  state = next;
  document.body.classList.toggle('live', next.phase === 'connected');
  $('update').hidden = next.update !== 'ready';
  $('open-at-login').checked = next.openAtLogin;
  $('version').textContent = next.version;
  const signedIn = !['welcome', 'unconfigured'].includes(next.phase);
  $('account').textContent = signedIn ? next.email : 'Not signed in';
  $('sign-out').hidden = !signedIn;
  $('privacy-open').classList.toggle('recorded', next.recorded);
  $('privacy-open').title = next.recorded ? 'Your admin can see website names while you are connected' : '';
  // It opens by itself once, so people know before their website names are seen.
  if (next.recorded && !next.privacySeen && !document.querySelector('dialog[open]')) openPrivacy();

  const phase = next.configured ? next.phase : 'unconfigured';
  // Redraw only when something visible changed, so typing, focus and live numbers are never interrupted.
  const key = JSON.stringify([phase, next.code, next.ip, phase !== 'connected' && next.ownIp, next.country, next.exitCountry, next.label, next.problem, next.warning, next.offline, next.firstTime, next.network, next.provider, next.laptopState, next.laptopProblem]);
  if (key === shown) return;
  const hadFocus = $('sheet').contains(document.activeElement);
  shown = key;
  if (phase !== lastPhase) speedTest = ''; // the UK and the normal internet have different speeds
  lastPhase = phase;
  const [mode, colour, top, sheet] = screens[phase](next);
  document.body.dataset.phase = phase;
  $('top').replaceChildren(...top);
  const parts = sheet.filter(Boolean);
  const tiles = parts.filter((part) => part.className === 'speeds');
  const rest = parts.filter((part) => part.className !== 'speeds');
  $('sheet').replaceChildren(...tiles, ...(rest.length ? [el('section', { className: 'pane glass' }, rest)] : []));
  document.querySelectorAll('#top > *, #sheet .pane > :not(form, .facts), #sheet form > *, .facts > div').forEach((node, i) => node.style.setProperty('--i', i));
  labelRoute();
  Scene.show(mode, colour, ...room());
  if (phase === 'welcome') $('email').focus();
  else if (hadFocus) $('sheet').querySelector('.actions button:not(:disabled)')?.focus();
  tick();
}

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

window.app.onStats((stats) => {
  if (!$('down')) return;
  Scene.sample(stats.down, stats.up);
  $('down').textContent = megabits(stats.down);
  $('up').textContent = megabits(stats.up);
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
    'When the app was last online, whether it is connected, its UK address, its speed and how much data it used.']],
  ['Your admin cannot see', [
    'Pages, searches, messages, passwords or files.',
    'Anything you open while disconnected.',
    'The name of your Wi-Fi.']],
  ['Good to know', [
    'Connect covers every browser and app on this laptop. Disconnect for personal use.',
    'Your admin can block websites and turn your access on or off.',
    'If the UK connection is lost, the internet pauses until it is back or you choose your normal internet.',
    'The company that provides the UK address carries this traffic. Like any internet company, it can see website names.',
    'To leave, open Settings and choose Remove this laptop. To have your records deleted, ask your admin.']],
];
function openPrivacy() {
  $('privacy-text').replaceChildren(...privacy(state.recorded).map(([heading, lines]) => el('section', {}, el('h3', {}, heading), el('ul', {}, lines.map((line) => el('li', {}, line))))));
  $('privacy').showModal();
  $('privacy-text').scrollTop = 0;
}
$('privacy-open').onclick = openPrivacy;
$('privacy-close').onclick = () => $('privacy').close();
$('privacy').onclose = () => { if (state.recorded && !state.privacySeen) act('privacySeen'); };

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

Scene.start();
setInterval(tick, 1000);
window.app.onState(render);
act('state');
