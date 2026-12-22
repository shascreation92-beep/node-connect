const REFRESH = 15_000;
const ONLINE_FOR = 150_000;
const COUNTRIES = { GB: 'United Kingdom', US: 'United States', CA: 'Canada', AU: 'Australia', IE: 'Ireland', DE: 'Germany', FR: 'France', NL: 'Netherlands', AE: 'United Arab Emirates' };
const PROBLEMS = {
  auth: 'Proxy sign-in rejected', refused: 'Proxy is refusing connections', unreachable: 'Proxy is not responding', country: 'Sites may see the wrong country',
};
const PAGES = { team: 'Team', activity: 'Activity' };

const root = document.getElementById('root');
const dialog = document.getElementById('dialog');
const toastBox = document.getElementById('toast');
let data = null;
let page = Object.hasOwn(PAGES, location.hash.slice(1)) ? location.hash.slice(1) : 'team';
let search = '';
let timer = null;
let logEntries = null;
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

function ipSelect(selected, { exclude, allowNone = true } = {}) {
  const options = data.proxies.filter((p) => p.id !== exclude).map((p) => {
    const free = p.maxUsers - peopleOn(p).length;
    const current = p.id === selected;
    const note = !p.enabled ? 'turned off' : free > 0 ? `${free} free` : 'full';
    return el('option', { value: p.id, selected: current, disabled: free < 1 && !current }, `${p.label} (${note})`);
  });
  return el('select', { name: 'proxyId' }, allowNone && el('option', { value: '', selected: !selected }, 'No IP yet'), options);
}

function approveDialog(device) {
  const known = data.users.find((u) => u.email === device.email);
  const guess = known?.name || device.email.split('@')[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  const best = known?.proxyId || data.proxies.find((p) => p.enabled && peopleOn(p).length < p.maxUsers)?.id || '';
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
  form({
    title: user.name,
    intro: user.email,
    fields: [
      el('label', { className: 'wide switch-row' }, 'Access', el('input', { type: 'checkbox', role: 'switch', name: 'enabled', checked: Boolean(user.enabled) })),
      field('Name', el('input', { name: 'name', value: user.name, required: true, maxLength: 80 })),
      field('IP', ipSelect(user.proxyId)),
      field('Laptops allowed', el('input', { name: 'deviceLimit', type: 'number', min: 1, max: 10, value: user.deviceLimit, required: true })),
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

function addDialog() {
  form({
    title: 'Add IPs',
    intro: 'Paste what your seller sent you. Put each IP on its own line.',
    fields: [
      field('Proxy details', el('textarea', { name: 'lines', required: true, spellcheck: false, placeholder: '203.0.113.10:8080:username:password' }), { wide: true, hint: 'Format: host:port:username:password' }),
      field('Name', el('input', { name: 'label', value: 'London', required: true, maxLength: 34 }), { hint: 'Numbered for you, like London 1' }),
      field('People per IP', el('input', { name: 'maxUsers', type: 'number', min: 1, max: 200, value: 5, required: true })),
      field('Country', countrySelect('GB')),
      field('Type', protocolSelect('http'), { hint: 'Your seller tells you which' }),
      field('Renewal date', el('input', { name: 'expiresOn', type: 'date' }), { wide: true, hint: 'Optional. You get a warning 5 days before' }),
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
          maxUsers: Number(values.get('maxUsers')), expiresOn: values.get('expiresOn'),
        };
      });
      const { added } = await api('POST', 'proxies', { items });
      return `Added ${plural(added, 'IP')}`;
    },
  });
}

function ipDialog(proxy) {
  const people = peopleOn(proxy).length;
  form({
    title: proxy.label,
    intro: `${plural(people, 'person uses', 'people use')} this IP.`,
    fields: [
      el('label', { className: 'wide switch-row' }, 'In use', el('input', { type: 'checkbox', role: 'switch', name: 'enabled', checked: Boolean(proxy.enabled) })),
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
        ...Object.fromEntries(values), port: Number(values.get('port')), maxUsers: Number(values.get('maxUsers')), enabled: values.has('enabled'),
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
  intro: `${plural(peopleOn(proxy).length, 'person switches', 'people switch')} to the new IP within about a minute.`,
  fields: [field('Move to', ipSelect('', { exclude: proxy.id, allowNone: false }), { wide: true })],
  submit: 'Move everyone',
  async save(values) {
    if (!values.get('proxyId')) throw new Error('No other IP has free places. Add an IP first.');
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

function alarmBlock() {
  const lines = [];
  for (const proxy of data.proxies) {
    const hit = peopleOn(proxy).map(statusOf).filter(([kind]) => kind === 'trouble');
    if (hit.length) lines.push(`${proxy.label}: ${hit[0][1].toLowerCase()} (${plural(hit.length, 'person', 'people')})`);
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
    el('td', { className: 'ends' }, el('button', { className: 'link', 'aria-label': `Edit ${user.name}`, onclick: () => personDialog(user) }, 'Edit'), accessSwitch(user)));
}

function group(title, facts, buttons, people) {
  return el('tbody', {},
    el('tr', { className: 'group' },
      el('th', { scope: 'rowgroup' }, title, el('span', { className: 'sub' }, facts.filter(Boolean).join(', '))),
      [0, 1, 2, 3].map((i) => el('td', { className: 'wide-only' }, facts[i] || '')),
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
      [`${proxy.host}`, `${everyone.length} of ${proxy.maxUsers} places used`, proxy.enabled ? renewal(proxy)?.text : 'Turned off'],
      [everyone.length ? el('button', { className: 'link', 'aria-label': `Move everyone off ${proxy.label}`, onclick: () => moveDialog(proxy) }, 'Move all') : null,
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
  const free = data.proxies.filter((p) => p.enabled).reduce((n, p) => n + Math.max(0, p.maxUsers - peopleOn(p).length), 0);
  const table = el('table', { className: 'team' });
  const heading = el('thead', {}, el('tr', {}, ['Person', 'Email', 'Now', 'Last seen', 'Data this month'].map((h, i) => el('th', { scope: 'col', className: i ? 'wide-only' : '' }, h)), el('th', { scope: 'col', className: 'ends' }, 'Access')));
  const fill = () => table.replaceChildren(heading, ...teamGroups());
  fill();
  return [requestsBlock(), alarmBlock(),
    el('div', { className: 'head' },
      el('div', {}, el('h1', {}, `${live} of ${data.users.length} connected`), el('p', {}, `${plural(data.proxies.length, 'IP')}, ${plural(free, 'free place')}`)),
      el('div', { className: 'tools' },
        el('input', { id: 'search', type: 'search', value: search, placeholder: 'Find a person', 'aria-label': 'Find a person', oninput(e) { search = e.target.value; fill(); } }),
        el('button', { className: 'btn main', onclick: addDialog }, 'Add IPs'))),
    table];
}

function activityPage() {
  if (!logEntries) return [el('h1', {}, 'Activity')];
  const when = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return [el('div', { className: 'head' }, el('div', {}, el('h1', {}, 'Activity'), el('p', {}, 'The last 200 admin changes. Websites people visit are never recorded.'))),
    logEntries.length ? el('ul', { className: 'log' }, logEntries.map((a) => el('li', {}, el('time', {}, when.format(a.at)), el('span', {}, a.text)))) : el('p', {}, 'Nothing has changed yet.')];
}

function draw() {
  const typing = document.activeElement?.id === 'search' ? document.activeElement.selectionStart : null;
  const waiting = pending().length;
  document.title = waiting ? `(${waiting}) Node Connect admin` : 'Node Connect admin';
  root.replaceChildren(el('div', { className: 'shell' },
    el('nav', { className: 'top', 'aria-label': 'Main' }, el('b', {}, 'Node Connect'),
      Object.entries(PAGES).map(([key, name]) => el('button', { 'aria-current': key === page ? 'page' : null, onclick: () => go(key) }, name)),
      el('button', { className: 'out', onclick: signOut }, 'Sign out')),
    el('main', {}, { team: teamPage, activity: activityPage }[page]())));
  lastStatus = new Map(data.users.map((u) => [u.id, statusOf(u)[1]]));
  if (typing !== null) {
    const box = document.getElementById('search');
    box?.focus();
    box?.setSelectionRange(typing, typing);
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
    const [state, log] = await Promise.all([api('GET', 'state'), page === 'activity' ? api('GET', 'activity') : null]);
    const before = JSON.stringify([data && { ...data, now: 0 }, logEntries]);
    data = state;
    if (log) logEntries = log.activity;
    const changed = before !== JSON.stringify([{ ...data, now: 0 }, logEntries]);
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

refresh().catch((problem) => { if (!root.childElementCount) { showLogin(); if (problem.code !== 'signed_out') toast(problem.message); } });
