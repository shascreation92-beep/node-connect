const REFRESH = 15_000;
const ONLINE_FOR = 150_000;
const COUNTRIES = { GB: 'United Kingdom', US: 'United States', CA: 'Canada', AU: 'Australia', IE: 'Ireland', DE: 'Germany', FR: 'France', NL: 'Netherlands', AE: 'United Arab Emirates' };
const PROBLEMS = {
  auth: 'Proxy sign-in rejected', refused: 'Proxy is refusing connections', unreachable: 'Proxy is not responding', country: 'Sites may see the wrong country',
};
const PAGES = { team: 'Team', ips: 'IPs', websites: 'Websites', activity: 'Activity', settings: 'Settings' };
const INSTALL = 'curl -fsSL https://raw.githubusercontent.com/shascreation92-beep/node-connect/main/gateway/install.sh -o install.sh && sudo bash install.sh';

const root = document.getElementById('root');
const dialog = document.getElementById('dialog');
const toastBox = document.getElementById('toast');
let data = null;
let page = Object.hasOwn(PAGES, location.hash.slice(1)) ? location.hash.slice(1) : 'team';
let search = '';
let timer = null;
let logEntries = null;
let extras = null;
let usage = null;
let web = null; // the website history on screen
const view = { user: '', days: 1, find: '', background: false };
let lastStatus = new Map();

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

async function api(method, path, body) {
  let response;
  try {
    response = await fetch(`/api/admin/${path}`, {
      method, headers: body && { 'content-type': 'application/json' }, body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the server. Check your internet connection.');
  }
  const reply = await response.json().catch(() => ({}));
  if (response.ok) return reply;
  if (reply.code === 'signed_out') showLogin();
  throw Object.assign(new Error(reply.error || 'The server did not answer properly. Try again.'), { code: reply.code });
}

function toast(message) {
  toastBox.textContent = message;
  toastBox.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => toastBox.classList.remove('show'), 3500);
}

// ---- Facts about the data ----
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const pending = () => data.devices.filter((d) => d.status === 'pending');
const peopleOn = (proxy) => data.users.filter((u) => u.proxyId === proxy.id);
// People who use another country now and come back to this IP. Their place is kept.
const savedOn = (proxy) => data.saved.filter((s) => s.proxyId === proxy.id).length;
const freeOn = (proxy) => Math.max(0, proxy.maxUsers - peopleOn(proxy).length - savedOn(proxy));
const countriesInUse = () => [...new Set(data.proxies.map((p) => p.country))].sort();
const countryOf = (code) => COUNTRIES[code] || code;
const laptopsOf = (user) => data.devices.filter((d) => d.userId === user.id && d.status === 'approved');
const isFresh = (device) => data.now - device.lastSeen < ONLINE_FOR;

function statusOf(user) {
  if (!user.enabled) return ['off', 'Access off'];
  const laptops = laptopsOf(user).filter(isFresh);
  const trouble = laptops.find((d) => d.problem && d.problem !== 'server');
  if (trouble) return ['trouble', PROBLEMS[trouble.problem] || 'Connection problem'];
  if (laptops.some((d) => d.connected)) return ['live', 'Connected'];
  if (!user.proxyId) return ['wait', 'Needs an IP'];
  return ['grey', 'Not connected'];
}

function ago(time) {
  if (!time) return 'never';
  const minutes = Math.floor((data.now - time) / 60_000);
  if (minutes < 3) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${plural(Math.floor(minutes / 60), 'hour')} ago`;
  return `${plural(Math.floor(minutes / 1440), 'day')} ago`;
}

function size(bytes) {
  if (bytes < 1e6) return bytes ? 'under 1 MB' : '0 MB';
  return bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
}

function usageOf(user) {
  const month = new Date(data.now).toISOString().slice(0, 7);
  return laptopsOf(user).filter((d) => d.usageMonth === month).reduce((sum, d) => sum + d.up + d.down, 0);
}

function healthOf(proxy) {
  if (!proxy.enabled) return ['grey', 'Turned off'];
  if (!proxy.checkedAt || proxy.health === 'new') return ['grey', 'First check in a few minutes'];
  if (proxy.health === 'down') return ['trouble', 'Not working'];
  if (proxy.health === 'country') return ['trouble', `Seen in ${COUNTRIES[proxy.seenCountry] || proxy.seenCountry}`];
  const speed = `${(proxy.latency / 1000).toFixed(1)} sec`;
  return proxy.health === 'slow' ? ['wait', `Slow, ${speed}`] : ['live', `Working, ${speed}`];
}

function renewal(proxy) {
  if (!proxy.expiresOn) return null;
  const today = new Date(data.now).setHours(0, 0, 0, 0);
  const days = Math.round((Date.parse(`${proxy.expiresOn}T00:00:00`) - today) / 86_400_000);
  if (days < 0) return { urgent: true, text: 'Renewal date has passed' };
  return { urgent: days <= 5, text: days ? `Renews in ${plural(days, 'day')}` : 'Renews today' };
}

// ---- Dialogs ----
function openDialog(...content) {
  dialog.replaceChildren(...content.flat());
  if (!dialog.open) dialog.showModal();
}
const closeDialog = () => dialog.close();
dialog.addEventListener('close', () => { dialog.replaceChildren(); if (data) draw(); });

function form({ title, intro, fields, submit, danger, left, save }) {
  const error = el('p', { className: 'error', role: 'alert', hidden: true });
  const button = el('button', { className: `btn main${danger ? ' danger' : ''}`, type: 'submit' }, submit);
  openDialog(el('form', {
    async onsubmit(event) {
      event.preventDefault();
      button.disabled = true;
      error.hidden = true;
      try {
        const done = await save(new FormData(event.target), event.target);
        await refresh();
        if (done) { closeDialog(); toast(done); }
      } catch (problem) {
        error.textContent = problem.message;
        error.hidden = false;
      }
      button.disabled = false;
    },
  },
  el('h2', {}, title), intro && el('p', {}, intro), fields && el('div', { className: 'fields' }, fields), error,
  el('div', { className: 'dialog-actions' }, button, el('button', { className: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'), left)));
}

const field = (label, control, { hint, wide } = {}) =>
  el('label', { className: wide ? 'wide' : '' }, label, control, hint && el('span', { className: 'hint' }, hint));

function ipSelect(selected, { exclude, country, saved = [], allowNone = true, allowBackup = false } = {}) {
  const many = countriesInUse().length > 1 && !country;
  const options = data.proxies.filter((p) => p.id !== exclude && (!country || p.country === country) && (!p.isBackup || allowBackup)).map((p) => {
    const free = freeOn(p) + (saved.includes(p.id) ? 1 : 0); // their own kept place
    const current = p.id === selected;
    const note = !p.enabled ? 'turned off' : p.health === 'down' ? 'not working' : p.isBackup ? `backup, ${free} free` : free > 0 ? `${free} free` : 'full';
    return el('option', { value: p.id, selected: current, disabled: free < 1 && !current }, `${p.label} (${many ? `${countryOf(p.country)}, ` : ''}${note})`);
  });
  return el('select', { name: 'proxyId' }, allowNone && el('option', { value: '', selected: !selected }, 'No IP yet'), options);
}

function approveDialog(device) {
  const known = data.users.find((u) => u.email === device.email);
  const guess = known?.name || device.email.split('@')[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  const best = known?.proxyId || data.proxies.find((p) => p.enabled && !p.isBackup && p.health !== 'down' && freeOn(p) > 0)?.id || '';
  const send = (form, replace) => api('POST', `requests/${device.id}/approve`, { name: form.get('name'), proxyId: form.get('proxyId'), replace });
  form({
    title: `Approve ${device.email}`,
    intro: `Laptop ${device.name}. Check that they gave you the code ${device.code}.`,
    fields: [field('Name', el('input', { name: 'name', value: guess, required: true, maxLength: 80 })), field('IP', ipSelect(best))],
    submit: 'Approve',
    async save(values) {
      try {
        await send(values, false);
      } catch (problem) {
        if (problem.code !== 'laptop_limit') throw problem;
        form({
          title: 'Replace their old laptop?', intro: `${problem.message} The old laptop loses access and this one takes its place.`,
          submit: 'Replace laptop', save: async () => { await send(values, true); return 'Approved on the new laptop'; },
        });
        return '';
      }
      return `Approved ${values.get('name')}`;
    },
  });
}

function rejectDialog(device) {
  form({
    title: 'Decline this request?', intro: `${device.email} on ${device.name} will see that it was declined.`, submit: 'Decline', danger: true,
    save: async () => { await api('POST', `requests/${device.id}/reject`, {}); return 'Request declined'; },
  });
}

function personDialog(user) {
  const laptops = laptopsOf(user);
  const countries = countriesInUse();
  const blocked = user.blockedCountries.split(',').filter(Boolean);
  const saved = data.saved.filter((s) => s.userId === user.id).map((s) => s.proxyId);
  const savedNames = data.proxies.filter((p) => saved.includes(p.id)).map((p) => p.label);
  form({
    title: user.name,
    intro: user.email,
    fields: [
      switchRow('enabled', user.enabled, 'Access'),
      field('Name', el('input', { name: 'name', value: user.name, required: true, maxLength: 80 })),
      field(countries.length > 1 ? 'IP in use now' : 'IP', ipSelect(user.proxyId, { saved }), { hint: savedNames.length ? `Also keeps ${savedNames.join(', ')}` : '' }),
      field('Laptops allowed', el('input', { name: 'deviceLimit', type: 'number', min: 1, max: 10, value: user.deviceLimit, required: true })),
      countries.length > 1 && el('div', { className: 'wide' }, el('b', {}, 'Countries they can choose'),
        el('div', { className: 'row' }, countries.map((code) => el('label', { className: 'check' }, el('input', { type: 'checkbox', name: 'country', value: code, checked: !blocked.includes(code) }), countryOf(code))))),
      el('div', { className: 'wide' }, el('b', {}, 'Laptops'), laptops.length
        ? el('ul', { className: 'laptops' }, laptops.map((d) => el('li', {},
          el('span', {}, el('b', {}, d.name), el('span', { className: 'hint' }, `Seen ${ago(d.lastSeen)}${d.exitIp ? `, sites see ${d.exitIp}` : ''}${d.version ? `, version ${d.version}` : ''}`)),
          el('button', { className: 'link', type: 'button', onclick: () => removeLaptop(d) }, 'Remove'))))
        : el('p', { className: 'hint' }, 'No laptop yet. They need to install the app and ask for access.')),
    ],
    left: el('button', { className: 'btn danger left', type: 'button', onclick: () => deletePerson(user) }, 'Delete person'),
    submit: 'Save',
    async save(values) {
      await api('PATCH', `users/${user.id}`, {
        name: values.get('name'), proxyId: values.get('proxyId'), deviceLimit: Number(values.get('deviceLimit')), enabled: values.has('enabled'),
        ...(countries.length > 1 && { blockedCountries: countries.filter((code) => !values.getAll('country').includes(code)) }),
      });
      return 'Saved. Their app updates within a minute';
    },
  });
}

const removeLaptop = (device) => form({
  title: `Remove ${device.name}?`, intro: 'It disconnects within about a minute and has to ask for access again.', submit: 'Remove laptop', danger: true,
  save: async () => { await api('DELETE', `devices/${device.id}`); return 'Laptop removed'; },
});

const deletePerson = (user) => form({
  title: `Delete ${user.name}?`,
  intro: 'Their laptops lose access. If you do not trust them, also change the proxy password with your seller and update it here.',
  submit: 'Delete person', danger: true,
  save: async () => { await api('DELETE', `users/${user.id}`); return `Deleted ${user.name}`; },
});

// Sellers usually give lines like host:port:username:password.
function readLine(line) {
  const url = line.match(/^(https?|socks5h?):\/\/(?:([^:@]*):(.*)@)?(\[[^\]]+\]|[^:/]+):(\d+)\/?$/i);
  if (url) {
    const plain = (v) => { try { return decodeURIComponent(v || ''); } catch { return v; } };
    return { protocol: /^socks/i.test(url[1]) ? 'socks5' : null, username: plain(url[2]), password: plain(url[3]), host: url[4].replace(/[[\]]/g, ''), port: Number(url[5]) };
  }
  const at = line.match(/^([^:@\s]+):(.+)@([^:@\s]+):(\d+)$/);
  if (at) return { username: at[1], password: at[2], host: at[3], port: Number(at[4]) };
  const plain = line.match(/^([^:\s]+):(\d+)(?::([^:\s]*):(.*))?$/);
  return plain && { host: plain[1], port: Number(plain[2]), username: plain[3] || '', password: plain[4] || '' };
}

const countrySelect = (value) => el('select', { name: 'country' }, Object.entries({ ...COUNTRIES, ...(value in COUNTRIES ? {} : { [value]: value }) })
  .map(([code, name]) => el('option', { value: code, selected: code === value }, name)));
const protocolSelect = (value) => el('select', { name: 'protocol' }, [['http', 'HTTP'], ['socks5', 'SOCKS5']]
  .map(([code, name]) => el('option', { value: code, selected: code === value }, name)));

const switchRow = (name, on, label, hint) => el('label', { className: 'wide switch-row' },
  el('span', {}, label, hint && el('span', { className: 'hint' }, hint)), el('input', { type: 'checkbox', role: 'switch', name, checked: Boolean(on) }));

// The name follows the country until someone types their own.
const IP_NAMES = { GB: 'London', US: 'USA' };
function addDialog() {
  const country = countrySelect('GB');
  const name = el('input', { name: 'label', value: IP_NAMES.GB, required: true, maxLength: 34 });
  let own = false;
  name.addEventListener('input', () => { own = true; });
  country.addEventListener('change', () => { if (!own) name.value = IP_NAMES[country.value] || countryOf(country.value); });
  form({
    title: 'Add IPs',
    intro: 'Paste what your seller sent you. Put each IP on its own line.',
    fields: [
      field('Proxy details', el('textarea', { name: 'lines', required: true, spellcheck: false, placeholder: '203.0.113.10:8080:username:password' }), { wide: true, hint: 'Format: host:port:username:password' }),
      field('Name', name, { hint: 'Numbered for you, like London 1' }),
      field('People per IP', el('input', { name: 'maxUsers', type: 'number', min: 1, max: 200, value: 5, required: true })),
      field('Country', country, { hint: 'People can choose between your countries' }),
      field('Type', protocolSelect('http'), { hint: 'Your seller tells you which' }),
      field('Renewal date', el('input', { name: 'expiresOn', type: 'date' }), { wide: true, hint: 'Optional. You get a warning 5 days before' }),
      switchRow('isBackup', false, 'Keep as backup', 'Stays empty until another IP fails'),
    ],
    submit: 'Add IPs',
    async save(values) {
      const label = values.get('label').trim();
      const used = new Set(data.proxies.map((p) => p.label.toLowerCase()));
      let number = 1;
      const items = values.get('lines').split('\n').map((l) => l.trim()).filter(Boolean).map((line, i) => {
        const read = readLine(line);
        if (!read) throw new Error(`Line ${i + 1} is not in the format host:port:username:password.`);
        while (used.has(`${label} ${number}`.toLowerCase())) number++;
        used.add(`${label} ${number}`.toLowerCase());
        return {
          ...read, protocol: read.protocol || values.get('protocol'), label: `${label} ${number}`, country: values.get('country'),
          maxUsers: Number(values.get('maxUsers')), expiresOn: values.get('expiresOn'), isBackup: values.has('isBackup'),
        };
      });
      const { added } = await api('POST', 'proxies', { items });
      return `Added ${plural(added, 'IP')}`;
    },
  });
}

function ipDialog(proxy) {
  const people = peopleOn(proxy).length + savedOn(proxy);
  form({
    title: proxy.label,
    intro: `${plural(people, 'person uses', 'people use')} this IP.`,
    fields: [
      switchRow('enabled', proxy.enabled, 'Turned on'),
      switchRow('isBackup', proxy.isBackup, 'Keep as backup', people ? 'Move everyone off it first' : 'Stays empty until another IP fails'),
      field('Name', el('input', { name: 'label', value: proxy.label, required: true, maxLength: 40 })),
      field('People per IP', el('input', { name: 'maxUsers', type: 'number', min: 1, max: 200, value: proxy.maxUsers, required: true })),
      field('Host', el('input', { name: 'host', value: proxy.host, required: true, spellcheck: false })),
      field('Port', el('input', { name: 'port', type: 'number', min: 1, max: 65535, value: proxy.port, required: true })),
      field('Username', el('input', { name: 'username', value: proxy.username, autocomplete: 'off', spellcheck: false })),
      field('Password', el('input', { name: 'password', type: 'password', autocomplete: 'new-password', placeholder: proxy.hasPassword ? 'Saved' : '' }), { hint: 'Leave blank to keep the saved one' }),
      field('Country', countrySelect(proxy.country)),
      field('Type', protocolSelect(proxy.protocol)),
      field('Renewal date', el('input', { name: 'expiresOn', type: 'date', value: proxy.expiresOn || '' }), { wide: true }),
    ],
    left: el('button', { className: 'btn danger left', type: 'button', onclick: () => deleteIp(proxy) }, 'Delete IP'),
    submit: 'Save',
    async save(values) {
      await api('PATCH', `proxies/${proxy.id}`, {
        ...Object.fromEntries(values), port: Number(values.get('port')), maxUsers: Number(values.get('maxUsers')), enabled: values.has('enabled'), isBackup: values.has('isBackup'),
      });
      return 'Saved. Apps update within a minute';
    },
  });
}

const deleteIp = (proxy) => form({
  title: `Delete ${proxy.label}?`, intro: 'This removes it from the panel. It does not cancel it with your seller.', submit: 'Delete IP', danger: true,
  save: async () => { await api('DELETE', `proxies/${proxy.id}`); return `Deleted ${proxy.label}`; },
});

const moveDialog = (proxy) => form({
  title: `Move everyone off ${proxy.label}`,
  intro: `${plural(peopleOn(proxy).length + savedOn(proxy), 'person switches', 'people switch')} to the new IP within about a minute.`,
  fields: [field('Move to', ipSelect('', { exclude: proxy.id, country: proxy.country, allowNone: false, allowBackup: true }), { wide: true })],
  submit: 'Move everyone',
  async save(values) {
    if (!values.get('proxyId')) throw new Error(`No other IP in ${countryOf(proxy.country)} has free places. Add one first.`);
    const { moved } = await api('POST', `proxies/${proxy.id}/move`, { toId: values.get('proxyId') });
    return `Moved ${plural(moved, 'person', 'people')}`;
  },
});

// ---- Pages ----
function requestsBlock() {
  const waiting = pending();
  if (!waiting.length) return null;
  return el('table', { className: 'waiting' },
    el('caption', {}, `${waiting.length} waiting for approval. Check the code with each person first.`),
    el('tbody', {}, waiting.map((d) => el('tr', {},
      el('td', { className: 'code' }, d.code),
      el('td', {}, el('b', {}, d.email), el('br'), `${d.name}, ${ago(d.createdAt)}`),
      el('td', {}, el('button', { className: 'btn main', onclick: () => approveDialog(d) }, 'Approve'), el('button', { className: 'btn', onclick: () => rejectDialog(d) }, 'Decline'))))));
}

function reportsBlock() {
  if (!data.reports.length) return null;
  return el('section', { className: 'panel reports' }, el('h2', {}, plural(data.reports.length, 'problem report')),
    el('ul', {}, data.reports.map((r) => {
      const user = data.users.find((u) => u.id === r.userId);
      const name = user?.name || 'Someone';
      return el('li', {},
        el('div', {}, el('b', {}, name), el('span', { className: 'hint' }, `${r.device}, ${ago(r.createdAt)}`), r.note && el('p', {}, r.note)),
        el('dl', {}, JSON.parse(r.facts).map(([label, value]) => el('div', {}, el('dt', {}, label), el('dd', {}, value)))),
        el('div', { className: 'row' },
          user && el('button', { className: 'btn', 'aria-label': `Edit ${name}`, onclick: () => personDialog(user) }, 'Change their IP'),
          el('button', { className: 'btn main', 'aria-label': `Mark the report from ${name} as solved`, onclick: run(() => api('DELETE', `reports/${r.id}`), 'Report closed') }, 'Solved')));
    })));
}

function alarmBlock() {
  const lines = [];
  for (const proxy of data.proxies) {
    const hit = peopleOn(proxy).map(statusOf).filter(([kind]) => kind === 'trouble');
    const [kind, health] = healthOf(proxy);
    if (kind === 'trouble') lines.push(`${proxy.label}: ${health.toLowerCase()}${peopleOn(proxy).length ? `, ${plural(peopleOn(proxy).length, 'person', 'people')} on it` : ''}`);
    else if (hit.length) lines.push(`${proxy.label}: ${hit[0][1].toLowerCase()} (${plural(hit.length, 'person', 'people')})`);
  }
  const inUse = data.proxies.filter((p) => p.enabled && !p.isBackup);
  for (const code of new Set(inUse.map((p) => p.country))) {
    if (inUse.filter((p) => p.country === code).length < 2 || data.proxies.some((p) => p.country === code && p.isBackup && p.enabled && p.health !== 'down')) continue;
    lines.push(`No backup IP is ready${countriesInUse().length > 1 ? ` for ${countryOf(code)}` : ''}. Add one, so people keep working if an IP fails`);
  }
  const due = data.proxies.filter((p) => renewal(p)?.urgent).map((p) => p.label);
  if (due.length) lines.push(`Renew ${due.length > 3 ? plural(due.length, 'IP') : due.join(', ')} with your seller, then update the date here`);
  return lines.length ? el('div', { className: 'alarm', role: 'alert' }, lines.map((l) => el('p', {}, l))) : null;
}

function accessSwitch(user) {
  return el('input', {
    type: 'checkbox', role: 'switch', checked: Boolean(user.enabled), 'aria-label': `Access for ${user.name}`,
    async onchange(event) {
      const on = event.target.checked;
      try {
        await api('PATCH', `users/${user.id}`, { enabled: on });
        toast(on ? `${user.name} is on` : `${user.name} is off. They disconnect within about a minute`);
      } catch (problem) { toast(problem.message); }
      await refresh().catch((problem) => toast(problem.message));
    },
  });
}

function personRow(user) {
  const [kind, label] = statusOf(user);
  const seen = Math.max(0, ...laptopsOf(user).map((d) => d.lastSeen || 0));
  // A short highlight points out people whose status just changed.
  const changed = lastStatus.has(user.id) && lastStatus.get(user.id) !== label;
  return el('tr', { className: `person${user.enabled ? '' : ' isoff'}${changed ? ' changed' : ''}` },
    el('td', { className: 'name' }, user.name, el('span', { className: 'sub' }, label)),
    el('td', { className: 'wide-only grey' }, user.email),
    el('td', { className: `wide-only ${kind}` }, label),
    el('td', { className: 'wide-only' }, ago(seen)),
    el('td', { className: 'wide-only' }, size(usageOf(user))),
    el('td', { className: 'ends' }, el('button', { className: 'link', 'aria-label': `Websites of ${user.name}`, onclick: () => { Object.assign(view, { user: user.id, find: '' }); web = null; go('websites'); } }, 'Websites'),
      el('button', { className: 'link', 'aria-label': `Edit ${user.name}`, onclick: () => personDialog(user) }, 'Edit'), accessSwitch(user)));
}

function group(title, facts, buttons, people) {
  return el('tbody', {},
    el('tr', { className: 'group' },
      el('th', { scope: 'rowgroup' }, title, el('span', { className: 'sub' }, facts.filter(Boolean).map((f) => (Array.isArray(f) ? f[1] : f)).join(', '))),
      [0, 1, 2, 3].map((i) => el('td', { className: `wide-only ${Array.isArray(facts[i]) ? facts[i][0] : ''}` }, Array.isArray(facts[i]) ? facts[i][1] : facts[i] || '')),
      el('td', { className: 'ends' }, buttons)),
    people.map(personRow));
}

function teamGroups() {
  const wanted = search.trim().toLowerCase();
  const matches = (u) => `${u.name} ${u.email}`.toLowerCase().includes(wanted);
  const homeless = data.users.filter((u) => !u.proxyId && matches(u));
  const groups = data.proxies.map((proxy) => {
    const everyone = peopleOn(proxy);
    const people = everyone.filter(matches);
    if (wanted && !people.length) return null;
    return group(proxy.label,
      [proxy.host, healthOf(proxy), proxy.isBackup ? `Backup for ${proxy.maxUsers}` : `${proxy.maxUsers - freeOn(proxy)} of ${proxy.maxUsers} places${countriesInUse().length > 1 ? `, ${countryOf(proxy.country)}` : ''}`, renewal(proxy)?.text],
      [everyone.length + savedOn(proxy) ? el('button', { className: 'link', 'aria-label': `Move everyone off ${proxy.label}`, onclick: () => moveDialog(proxy) }, 'Move all') : null,
        el('button', { className: 'link', 'aria-label': `Edit ${proxy.label}`, onclick: () => ipDialog(proxy) }, 'Edit IP')], people);
  });
  if (homeless.length) groups.unshift(group('No IP yet', ['Edit a person to give them one'], [], homeless));
  const found = groups.filter(Boolean);
  return found.length ? found : [el('tbody', {}, el('tr', {}, el('td', { colSpan: 6 }, `No one matches “${search}”.`)))];
}

function teamPage() {
  if (!data.proxies.length) {
    return [requestsBlock(), el('div', { className: 'start' }, el('h1', {}, 'Add your first IP'),
      el('p', {}, 'Buy one proxy from your seller and paste its details here. Then send your team the app and approve them as they ask.'),
      el('button', { className: 'btn main', onclick: addDialog }, 'Add IPs'))];
  }
  const live = data.users.filter((u) => statusOf(u)[0] === 'live').length;
  const free = data.proxies.filter((p) => p.enabled && !p.isBackup).reduce((n, p) => n + freeOn(p), 0);
  const table = el('table', { className: 'team' });
  const heading = el('thead', {}, el('tr', {}, ['Person', 'Email', 'Now', 'Last seen', 'Data this month'].map((h, i) => el('th', { scope: 'col', className: i ? 'wide-only' : '' }, h)), el('th', { scope: 'col', className: 'ends' }, 'Access')));
  const fill = () => table.replaceChildren(heading, ...teamGroups());
  fill();
  return [requestsBlock(), reportsBlock(), alarmBlock(),
    el('div', { className: 'head' },
      el('div', {}, el('h1', {}, `${live} of ${data.users.length} connected`), el('p', {}, `${plural(data.proxies.length, 'IP')}, ${plural(free, 'free place')}, ${plural(data.proxies.filter((p) => p.isBackup).length, 'backup')}`)),
      el('div', { className: 'tools' },
        el('input', { id: 'search', type: 'search', value: search, placeholder: 'Find a person', 'aria-label': 'Find a person', oninput(e) { search = e.target.value; fill(); } }),
        el('button', { className: 'btn main', onclick: addDialog }, 'Add IPs'))),
    table];
}

function activityPage() {
  if (!logEntries) return [el('h1', {}, 'Activity')];
  const when = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return [el('div', { className: 'head' }, el('div', {}, el('h1', {}, 'Activity'), el('p', {}, 'The last 200 admin changes.'))),
    logEntries.length ? el('ul', { className: 'log' }, logEntries.map((a) => el('li', {}, el('time', {}, when.format(a.at)), el('span', {}, a.text)))) : el('p', {}, 'Nothing has changed yet.')];
}

// ---- IPs: how much each is used, and which work websites open through it ----
const localDay = () => new Intl.DateTimeFormat('en-CA').format(new Date());
const speedText = (bits) => (bits < 50_000 ? '0 Mbps' : `${(bits / 1e6).toFixed(bits < 1e7 ? 1 : 0)} Mbps`);
const speedNow = (user) => laptopsOf(user).filter((d) => isFresh(d) && d.connected).reduce((sum, d) => sum + d.speed, 0);
const usedBy = (user) => usage?.people.find((p) => p.userId === user.id) || { today: 0, week: 0, peak: 0 };
const total = (people, pick) => people.reduce((sum, u) => sum + pick(u), 0);
const RESULTS = {
  open: ['live', 'Opens'], 'turned-away': ['wait', 'Turned the test away'], seller: ['trouble', 'Refused by the seller'], silent: ['trouble', 'No answer'],
};

const testIp = async (proxy) => { proxy.siteTest = JSON.stringify(await api('POST', `proxies/${proxy.id}/test`, {})); };

async function testEveryIp(event) {
  const button = event.target;
  button.disabled = true;
  const list = data.proxies.filter((p) => p.enabled);
  try {
    for (const [i, proxy] of list.entries()) {
      button.textContent = `Testing ${i + 1} of ${list.length}`;
      await testIp(proxy);
    }
    toast('All IPs tested');
  } catch (problem) { toast(problem.message); }
  await refresh().catch(() => {});
  draw();
}

const workSitesDialog = () => form({
  title: 'Work websites', intro: 'Add the websites your team needs most. Each IP can then be tested against them.',
  fields: [field('Websites', el('textarea', { name: 'sites', spellcheck: false, placeholder: 'example.com', value: usage.workSites.join('\n') }), { wide: true, hint: 'One on each line, up to 10' })],
  submit: 'Save',
  async save(values) {
    await api('PUT', 'work-sites', { sites: values.get('sites').split('\n').map((l) => l.trim()).filter(Boolean) });
    return 'Saved. Test your IPs next';
  },
});

function ipCard(proxy) {
  const people = peopleOn(proxy).sort((a, b) => usedBy(b).today - usedBy(a).today);
  const [kind, health] = healthOf(proxy);
  const most = Math.max(1, ...people.map((u) => usedBy(u).today));
  const test = proxy.siteTest && JSON.parse(proxy.siteTest);
  return el('section', { className: 'panel ip' },
    el('div', { className: 'ip-head' }, el('h2', {}, proxy.label), el('b', { className: kind }, health)),
    el('dl', { className: 'numbers' }, [
      ['Now', speedText(total(people, speedNow))], ['Today', size(total(people, (u) => usedBy(u).today))],
      ['Last 7 days', size(total(people, (u) => usedBy(u).week))], ['People', proxy.isBackup ? 'Backup' : `${proxy.maxUsers - freeOn(proxy)} of ${proxy.maxUsers}`],
    ].map(([name, value]) => el('div', {}, el('dt', {}, name), el('dd', {}, value)))),
    people.length ? el('ul', { className: 'bars' }, people.map((u) => {
      const used = usedBy(u);
      const bar = el('i', {});
      bar.style.width = `${(used.today / most) * 100}%`;
      return el('li', {}, el('b', {}, u.name), el('span', {}, `${size(used.today)} today`), bar,
        el('small', {}, `${speedText(speedNow(u))} now, busiest minute ${speedText(used.peak)}, ${size(used.week)} in 7 days`));
    })) : null,
    usage.workSites.length ? el('div', { className: 'tests' },
      el('div', { className: 'ip-head' }, el('b', {}, 'Work websites'), el('span', { className: 'hint' }, test ? `Tested ${ago(test.at)}` : 'Not tested yet'),
        el('button', { className: 'link', 'aria-label': `Test ${proxy.label}`, onclick: run(() => testIp(proxy), `${proxy.label} tested`) }, 'Test')),
      test && el('ul', {}, test.results.map((t) => el('li', {}, t.site, el('b', { className: RESULTS[t.result][0] }, RESULTS[t.result][1]))))) : null);
}

function ipsPage() {
  if (!usage) return [el('h1', {}, 'IPs')];
  const live = data.users.filter((u) => speedNow(u) > 0);
  const away = data.proxies.some((p) => p.siteTest?.includes('turned-away'));
  return [el('div', { className: 'head' },
    el('div', {}, el('h1', {}, 'IPs'), el('p', {}, `${speedText(total(live, speedNow))} now, ${size(total(data.users, (u) => usedBy(u).today))} today. Data arrives about every 10 minutes.`)),
    el('div', { className: 'tools' },
      el('button', { className: 'btn', onclick: workSitesDialog }, usage.workSites.length ? 'Work websites' : 'Add work websites'),
      usage.workSites.length && data.proxies.length ? el('button', { className: 'btn main', onclick: testEveryIp }, 'Test every IP') : null)),
  away && el('p', { className: 'note' }, el('b', {}, 'Turned the test away'), ' does not always mean blocked. Some websites refuse every automatic test, so open it once in a real browser on that IP.'),
  el('div', { className: 'panels' }, data.proxies.map(ipCard))];
}

// ---- Websites ----
// Traffic that programs and pages create by themselves.
const BACKGROUND = /(^|\.)(no-name|gstatic\.com|googleapis\.com|googleusercontent\.com|google-analytics\.com|googletagmanager\.com|googletagservices\.com|googlesyndication\.com|googleadservices\.com|doubleclick\.net|gvt1\.com|gvt2\.com|ggpht\.com|ytimg\.com|fbcdn\.net|cdninstagram\.com|twimg\.com|licdn\.com|microsoft\.com|windows\.com|windows\.net|windowsupdate\.com|msftconnecttest\.com|msftncsi\.com|msedge\.net|azureedge\.net|azure\.com|msn\.com|live\.com|office\.net|digicert\.com|sectigo\.com|lencr\.org|verisign\.com|globalsign\.com|akamaized\.net|akamai\.net|akamaihd\.net|akamaiedge\.net|cloudfront\.net|amazonaws\.com|cloudflare\.com|cloudflareinsights\.com|cloudflare-dns\.com|cloudflare-ech\.com|jsdelivr\.net|unpkg\.com|fastly\.net|fontawesome\.com|typekit\.net|hotjar\.com|clarity\.ms|segment\.io|sentry\.io|newrelic\.com|nr-data\.net|adnxs\.com|criteo\.com|criteo\.net|rubiconproject\.com|pubmatic\.com|taboola\.com|outbrain\.com|scorecardresearch\.com|quantserve\.com|adsrvr\.org|bing\.net|mozilla\.org|mozilla\.net|firefox\.com|kaspersky\.com|avast\.com|avcdn\.net|mcafee\.com|norton\.com)$/;
const siteName = (site) => (site === 'no-name' ? 'Apps without a website name' : site);
const nameOf = (id) => data.users.find((u) => u.id === id)?.name || 'Someone';
const blocksOn = (site) => web.blocks.filter((b) => site === b.site || site.endsWith(`.${b.site}`));

async function loadWeb() {
  const asked = `${view.user}|${view.days}`;
  const reply = await api('GET', `websites?today=${localDay()}&days=${view.days}&user=${view.user}`);
  if (asked === `${view.user}|${view.days}`) web = reply;
}
const show = (change) => async () => {
  Object.assign(view, change);
  try { await loadWeb(); } catch (problem) { toast(problem.message); }
  if (page === 'websites') draw();
};

function blockDialog(site = '') {
  form({
    title: site ? `Block ${site}?` : 'Block a website',
    intro: site ? `It also blocks every address inside it, like mail.${site}. Open pages close within about a minute.` : 'It also blocks every address inside it. Open pages close within about a minute.',
    fields: [
      !site && field('Website', el('input', { name: 'site', required: true, spellcheck: false, placeholder: 'example.com' }), { wide: true }),
      field('Block for', el('select', { name: 'userId' }, el('option', { value: '', selected: !view.user }, 'Everyone'),
        data.users.map((u) => el('option', { value: u.id, selected: u.id === view.user }, u.name))), { wide: true, hint: 'Blocks work while Node Connect is connected' }),
    ].filter(Boolean),
    submit: 'Block', danger: true,
    async save(values) {
      const reply = await api('POST', 'blocks', { site: site || values.get('site'), userId: values.get('userId') });
      await loadWeb();
      return `${reply.site} is blocked for ${values.get('userId') ? nameOf(values.get('userId')) : 'everyone'}`;
    },
  });
}
const allow = (b) => run(async () => { await api('DELETE', 'blocks', { site: b.site, userId: b.userId }); await loadWeb(); draw(); }, `${b.site} is allowed again`);

function siteRows() {
  const wanted = view.find.trim().toLowerCase();
  const rows = web.sites.filter((s) => (view.background || !BACKGROUND.test(s.site)) && s.site.includes(wanted));
  if (!rows.length) return el('tr', {}, el('td', { colSpan: 5 }, web.sites.length ? 'Nothing matches.' : 'Nothing yet. Websites appear about 10 minutes after someone opens them.'));
  return rows.map((s) => {
    const blocked = blocksOn(s.site);
    const mine = blocked.filter((b) => !b.userId || !view.user || b.userId === view.user);
    return el('tr', { className: 'person' },
      el('td', { className: 'name' }, siteName(s.site), el('span', { className: 'sub' }, `${ago(s.last)}, ${size(s.bytes)}`)),
      el('td', { className: 'wide-only' }, view.user ? plural(s.opens, 'connection') : plural(s.people, 'person', 'people')),
      el('td', { className: 'wide-only' }, size(s.bytes)),
      el('td', { className: 'wide-only' }, ago(s.last)),
      el('td', { className: 'ends' }, mine.length > 0
        && el('b', { className: 'trouble' }, `Blocked for ${mine.some((b) => !b.userId) ? 'everyone' : mine.length > 1 ? plural(mine.length, 'person', 'people') : nameOf(mine[0].userId)}`),
      s.site !== 'no-name' && !(mine.length && view.user) && !mine.some((b) => !b.userId) && el('button', { className: 'link', 'aria-label': `Block ${s.site}`, onclick: () => blockDialog(s.site) }, 'Block')));
  });
}

function websitesPage() {
  if (!web) return [el('h1', {}, 'Websites')];
  const rows = el('tbody', {});
  const fill = () => rows.replaceChildren(...[siteRows()].flat());
  fill();
  const old = data.devices.filter((d) => d.status === 'approved' && (!view.user || d.userId === view.user) && isFresh(d) && d.version.localeCompare('1.5.0', 'en', { numeric: true }) < 0);
  const choose = (label, options, chosen, pick) => el('select', { 'aria-label': label, onchange: (e) => pick(e.target.value)() }, options.map(([value, text]) => el('option', { value, selected: String(value) === String(chosen) }, text)));
  return [
    el('div', { className: 'head' },
      el('div', {}, el('h1', {}, 'Websites'), el('p', {}, 'Names only, while connected. The app tells people about this. Deleted after 14 days.')),
      el('div', { className: 'tools' },
        choose('Person', [['', 'Everyone'], ...data.users.map((u) => [u.id, u.name])], view.user, (user) => show({ user })),
        choose('Period', [[1, 'Today'], [7, 'Last 7 days'], [14, 'Last 14 days']], view.days, (days) => show({ days: Number(days) })),
        el('input', { id: 'site-search', type: 'search', value: view.find, placeholder: 'Find a website', 'aria-label': 'Find a website', oninput: (e) => { view.find = e.target.value; fill(); } }),
        el('button', { className: 'btn main', onclick: () => blockDialog() }, 'Block a website'))),
    !web.record && el('div', { className: 'alarm' }, 'Website history is off. Blocks still work.'),
    old.length ? el('p', { className: 'note' }, `${plural(old.length, 'laptop')} still ${old.length === 1 ? 'uses' : 'use'} an older app. History and blocks need version 1.5.0.`) : null,
    el('table', { className: 'team sites' },
      el('thead', {}, el('tr', {}, ['Website', view.user ? 'Opened' : 'Used by', 'Data', 'Last opened'].map((h, i) => el('th', { scope: 'col', className: i ? 'wide-only' : '' }, h)), el('th', { scope: 'col', className: 'ends' }))), rows),
    el('div', { className: 'row' }, el('button', { className: 'btn', onclick: run(async () => { await loadWeb(); draw(); }) }, 'Refresh'),
      el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: view.background, onchange: (e) => { view.background = e.target.checked; fill(); } }), 'Show background traffic, like ads and Windows updates')),
    el('div', { className: 'panels after' },
      el('section', { className: 'panel' }, el('h2', {}, 'Blocked websites'),
        web.blocks.length ? el('ul', { className: 'laptops' }, web.blocks.map((b) => el('li', {}, el('span', {}, el('b', {}, b.site), el('span', { className: 'hint' }, b.userId ? nameOf(b.userId) : 'Everyone')),
          el('button', { className: 'link', 'aria-label': `Allow ${b.site}`, onclick: allow(b) }, 'Allow')))) : el('p', {}, 'Nothing is blocked. Blocks work while Node Connect is connected. After someone disconnects, their normal internet has no blocks.')),
      el('section', { className: 'panel' }, el('h2', {}, 'History'),
        el('p', {}, 'Tell your team in writing before you use this. Connect covers their personal browsing too.'),
        el('ul', { className: 'laptops' }, el('li', {}, 'Keep website history', el('input', { type: 'checkbox', role: 'switch', checked: web.record, 'aria-label': 'Keep website history',
          onchange: run(async () => { await api('PATCH', 'websites', { on: !web.record }); await loadWeb(); draw(); }, web.record ? 'History is off. Apps stop within a minute' : 'History is on') }))),
        el('div', { className: 'row' }, el('button', { className: 'btn danger', onclick: () => form({
          title: 'Delete all website history?', intro: 'This removes it for everyone and cannot be undone. Blocks stay.', submit: 'Delete history', danger: true,
          save: async () => { await api('DELETE', 'websites'); await loadWeb(); return 'History deleted'; },
        }) }, 'Delete history')))),
  ];
}

// ---- Settings ----
const pushReady = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
let thisPhone = null; // this browser's own alert subscription

function deviceName() {
  const agent = navigator.userAgent;
  const device = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android phone' : /Windows/.test(agent) ? 'Windows PC' : /Mac/.test(agent) ? 'Mac' : 'Device';
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : 'Safari';
  return `${device}, ${browser}`;
}

const readKey = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function turnOnAlerts() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in the browser, then try again.');
  const worker = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  await (await worker.pushManager.getSubscription())?.unsubscribe();
  const made = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: readKey(extras.alerts.publicKey) });
  const { endpoint, keys } = made.toJSON();
  await api('POST', 'phones', { endpoint, p256dh: keys.p256dh, auth: keys.auth, name: deviceName() });
  thisPhone = endpoint;
}

const run = (action, done) => async (event) => {
  const button = event.target;
  button.disabled = true;
  try {
    await action();
    if (done) toast(done);
    await refresh();
  } catch (problem) { toast(problem.message); }
  button.disabled = false;
};

function alertsBlock() {
  const { phones } = extras.alerts;
  const here = phones.some((p) => p.endpoint === thisPhone);
  const iphone = /iPhone|iPad/.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches;
  return el('section', { className: 'panel' }, el('h2', {}, 'Phone alerts'),
    el('p', {}, 'Get a message when someone asks for access or reports a problem, an IP fails or recovers, or the gateway stops. Open this page on your phone and turn alerts on there.'),
    iphone && el('p', {}, el('b', {}, 'On iPhone: '), 'tap Share, then Add to Home Screen, and open Node Connect from there first.'),
    phones.length ? el('ul', { className: 'laptops' }, phones.map((p) => el('li', {},
      el('span', {}, el('b', {}, p.name), p.endpoint === thisPhone && ' (this device)'),
      el('button', { className: 'link', onclick: run(() => api('DELETE', `phones/${p.id}`), 'Alerts are off for that device') }, 'Remove')))) : null,
    el('div', { className: 'row' },
      !here && el('button', { className: 'btn main', disabled: !pushReady, onclick: run(turnOnAlerts, 'Alerts are on for this device') }, 'Turn on alerts here'),
      phones.length ? el('button', { className: 'btn', onclick: run(() => api('POST', 'phones/test', {}), 'Test alert sent') }, 'Send a test') : null),
    !pushReady && !iphone && el('p', { className: 'hint' }, 'This browser cannot receive alerts. Use Chrome on Android.'));
}

const copyBox = (label, value) => el('div', { className: 'copy' }, el('span', { className: 'hint' }, label), el('code', {}, value),
  el('button', { className: 'btn', type: 'button', onclick: async () => { await navigator.clipboard.writeText(value); toast('Copied'); } }, 'Copy'));

async function newGateway() {
  const { key } = await api('POST', 'gateway', {});
  openDialog(el('form', { method: 'dialog' }, el('h2', {}, 'Install the gateway'),
    el('p', {}, 'Use a new Ubuntu server that does not host a website. Sign in to it, then run this command:'),
    copyBox('Command', INSTALL),
    el('p', {}, 'It asks for two things:'), copyBox('Panel address', location.origin), copyBox('Gateway key, shown only now', key),
    el('p', {}, 'When it says Done, come back here and turn the gateway on.'),
    el('div', { className: 'dialog-actions' }, el('button', { className: 'btn main' }, 'I have copied the key'))));
}

const confirmGateway = (title, intro, submit, action, done) => form({ title, intro, submit, danger: true, save: async () => { await action(); return done; } });

function gatewayBlock() {
  const g = extras.gateway;
  const answering = g.seen && extras.now - g.seen < 3 * 60_000;
  const status = !g.created ? 'Not set up' : !g.seen ? 'Waiting for the server to report in' : answering ? `Running on ${g.host}` : `Last heard from ${ago(g.seen)}`;
  return el('section', { className: 'panel' }, el('h2', {}, 'Gateway'),
    el('p', {}, 'Your own small server between laptops and proxies. Proxy passwords never reach a laptop, turning someone off works within about 10 seconds, and laptops get a second way to reach this panel.'),
    el('ul', { className: 'laptops' },
      el('li', {}, 'Server', el('b', { className: g.created && g.seen ? (answering ? 'live' : 'trouble') : '' }, status)),
      g.seen ? el('li', {}, el('span', {}, 'Send everyone through it', el('span', { className: 'hint' }, 'If this server stops, nobody can connect until it is back or you turn this off')),
        el('input', { type: 'checkbox', role: 'switch', checked: g.on, 'aria-label': 'Send everyone through the gateway', onchange: run(() => api('PATCH', 'gateway', { on: !g.on }), g.on ? 'Gateway is off. Laptops switch within a minute' : 'Gateway is on. Laptops switch within a minute') })) : null),
    el('div', { className: 'row' },
      !g.created ? el('button', { className: 'btn main', onclick: run(newGateway) }, 'Set up the gateway')
        : [el('button', { className: 'btn', onclick: () => confirmGateway('Make a new gateway key?', 'The old key stops working at once, and the gateway turns off until you install it again.', 'Make a new key', async () => { closeDialog(); await newGateway(); }, '') }, 'New key'),
          el('button', { className: 'btn danger', onclick: () => confirmGateway('Remove the gateway?', 'Laptops go back to connecting to the proxies directly.', 'Remove', () => api('DELETE', 'gateway'), 'Gateway removed') }, 'Remove')]));
}

const PERIODS = [['', 'Show only the price'], ['month', 'Every month'], ['year', 'Every year'], ['once', 'One time']];
const priceText = ({ price, period }) => (price ? `$${price}${period === 'once' ? ' one time' : period && ` a ${period}`}` : 'Not shown');
const offerDialog = () => form({
  title: 'Price in the app', intro: 'New people see this on the first screen, before they enter their email.',
  fields: [
    field('Price in US dollars', el('input', { name: 'price', type: 'number', min: 0, max: 100000, step: 'any', value: extras.offer.price, required: true }), { hint: 'Enter 0 to hide it' }),
    field('How often', el('select', { name: 'period' }, PERIODS.map(([value, name]) => el('option', { value, selected: value === extras.offer.period }, name)))),
    field('How to pay', el('input', { name: 'pay', value: extras.offer.pay, maxLength: 120, placeholder: 'Message Faizan on WhatsApp' }), { wide: true, hint: 'Optional. Do not write bank or card numbers here, everyone with the app can read it' }),
  ],
  submit: 'Save',
  async save(values) {
    await api('PUT', 'offer', { price: Number(values.get('price')), period: values.get('period'), pay: values.get('pay') });
    return 'Saved. New people see it now';
  },
});
const offerBlock = () => el('section', { className: 'panel' }, el('h2', {}, 'Price in the app'),
  el('p', {}, 'People see it before they ask for access. The app does not take payments. Approve people after they have paid you.'),
  el('ul', { className: 'laptops' }, el('li', {}, 'Price', el('b', {}, priceText(extras.offer))), extras.offer.pay && el('li', {}, 'How to pay', el('b', {}, extras.offer.pay))),
  el('div', { className: 'row' }, el('button', { className: 'btn', onclick: offerDialog }, 'Change')));

const settingsPage = () => [el('div', { className: 'head' }, el('h1', {}, 'Settings')), extras && el('div', { className: 'panels' }, offerBlock(), alertsBlock(), gatewayBlock())];

function draw() {
  const typing = ['search', 'site-search'].includes(document.activeElement?.id) ? [document.activeElement.id, document.activeElement.selectionStart] : null;
  const waiting = pending().length + data.reports.length;
  document.title = waiting ? `(${waiting}) Node Connect admin` : 'Node Connect admin';
  root.replaceChildren(el('div', { className: 'shell' },
    el('nav', { className: 'top', 'aria-label': 'Main' }, el('b', {}, 'Node Connect'),
      Object.entries(PAGES).map(([key, name]) => el('button', { 'aria-current': key === page ? 'page' : null, onclick: () => go(key) }, name)),
      el('button', { className: 'out', onclick: signOut }, 'Sign out')),
    el('main', {}, { team: teamPage, ips: ipsPage, websites: websitesPage, activity: activityPage, settings: settingsPage }[page]())));
  lastStatus = new Map(data.users.map((u) => [u.id, statusOf(u)[1]]));
  if (typing !== null) {
    const box = document.getElementById(typing[0]);
    box?.focus();
    box?.setSelectionRange(typing[1], typing[1]);
  }
}

async function go(next) {
  page = next;
  history.replaceState(null, '', `#${next}`);
  draw();
  await refresh().catch((problem) => toast(problem.message));
}

async function refresh() {
  clearTimeout(timer);
  try {
    const [state, log, more, used] = await Promise.all([
      api('GET', 'state'), page === 'activity' ? api('GET', 'activity') : null, page === 'settings' ? api('GET', 'extras') : null,
      page === 'ips' ? api('GET', `usage?today=${localDay()}&days=7`) : null,
      page === 'websites' && !web ? loadWeb() : null, // later only when asked, because it is a big question for the server
    ]);
    const before = JSON.stringify([data && { ...data, now: 0 }, logEntries, extras, usage, web]);
    data = state;
    if (log) logEntries = log.activity;
    if (more) extras = more;
    if (used) usage = used;
    const changed = before !== JSON.stringify([{ ...data, now: 0 }, logEntries, extras, usage, web]);
    // Leave the page alone while a dialog is open or nothing changed, so clicks never miss.
    if (!dialog.open && (changed || !root.querySelector('.shell'))) draw();
  } finally {
    if (data) timer = setTimeout(() => refresh().catch(() => {}), document.hidden ? REFRESH * 4 : REFRESH);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && data) refresh().catch(() => {}); });

async function signOut() {
  await api('POST', 'logout', {}).catch(() => {});
  showLogin();
}

function showLogin() {
  clearTimeout(timer);
  data = null;
  if (dialog.open) dialog.close();
  const error = el('p', { className: 'error', role: 'alert', hidden: true });
  const input = el('input', { id: 'key', type: 'password', name: 'key', required: true, autocomplete: 'current-password' });
  const button = el('button', { className: 'btn main', type: 'submit' }, 'Sign in');
  root.replaceChildren(el('div', { className: 'login' }, el('b', {}, 'Node Connect'),
    el('form', {
      async onsubmit(event) {
        event.preventDefault();
        button.disabled = true;
        error.hidden = true;
        try {
          await api('POST', 'login', { key: input.value });
          await refresh();
        } catch (problem) {
          error.textContent = problem.message;
          error.hidden = false;
          button.disabled = false;
          input.select();
        }
      },
    }, el('h1', {}, 'Admin sign in'),
    // Lets password managers save the key.
    el('input', { type: 'text', name: 'username', value: 'admin', autocomplete: 'username', hidden: true }),
    el('label', { htmlFor: 'key' }, 'Admin key from setup'), el('div', {}, input, button), error)));
  input.focus();
}

if (pushReady) {
  navigator.serviceWorker.getRegistration('/').then((worker) => worker?.pushManager.getSubscription())
    .then((made) => { thisPhone = made?.endpoint || null; if (data) draw(); }).catch(() => {});
}

refresh().catch((problem) => { if (!root.childElementCount) { showLogin(); if (problem.code !== 'signed_out') toast(problem.message); } });
