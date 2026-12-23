// Which websites this laptop opens, by name only, and which ones the admin has blocked.
const net = require('node:net');

const NO_NAME = 'no-name'; // traffic to a plain address
const MAX_SITES = 400;
// Endings like co.uk, where the name before them is still needed.
const SECOND_LEVEL = /^(co|com|net|org|gov|gob|gub|go|edu|ac|or|ne|mil|sch|nhs|police|ltd|plc|me|nom|id|web)$/;
// Hosts where every customer has their own address.
const SHARED = /(^|\.)(github\.io|blogspot\.com|wordpress\.com|workers\.dev|pages\.dev|vercel\.app|netlify\.app|herokuapp\.com|myshopify\.com|web\.app|wixsite\.com|weebly\.com)$/;

// news.bbc.co.uk becomes bbc.co.uk, so one website is one line.
function siteOf(host) {
  const name = String(host).toLowerCase().replace(/\.$/, '');
  if (net.isIP(name)) return NO_NAME;
  const parts = name.split('.');
  const keep = SHARED.test(name) || (parts.at(-1).length === 2 && SECOND_LEVEL.test(parts.at(-2) || '')) ? 3 : 2;
  return parts.slice(-keep).join('.');
}

// The website's name from the first bytes of a secure connection, for programs that look names up
// themselves. Returns null while more bytes are needed, and '' when there is no name.
function nameInHello(data) {
  if (data.length < 5) return null;
  if (data[0] !== 22 || data[1] !== 3) return '';
  const end = 5 + data.readUInt16BE(3);
  if (data.length < end) return null;
  try {
    let at = 5 + 4 + 2 + 32;
    at += 1 + data[at]; // session
    at += 2 + data.readUInt16BE(at); // ciphers
    at += 1 + data[at]; // compression
    const last = Math.min(end, at + 2 + data.readUInt16BE(at));
    at += 2;
    while (at + 4 <= last) {
      const [type, size] = [data.readUInt16BE(at), data.readUInt16BE(at + 2)];
      if (type === 0) return data.toString('latin1', at + 9, at + 9 + data.readUInt16BE(at + 7));
      at += 4 + size;
    }
  } catch { /* not a normal hello */ }
  return '';
}

// Keeps counts until the server has them.
class SiteLog {
  #sites = new Map();

  constructor(now = Date.now) {
    this.now = now;
  }

  add(host, bytes, opens = 0) {
    const site = siteOf(host);
    const entry = this.#sites.get(site) || [0, 0, 0];
    this.#sites.delete(site);
    this.#sites.set(site, [entry[0] + opens, entry[1] + bytes, this.now()]);
    if (this.#sites.size > MAX_SITES) this.#sites.delete(this.#sites.keys().next().value);
  }

  take() {
    const sites = Object.fromEntries(this.#sites);
    this.#sites.clear();
    return sites;
  }

  // Puts back what the server did not receive.
  restore(sites) {
    const newer = this.#sites;
    this.#sites = new Map(Object.entries(sites));
    for (const [site, [opens, bytes, last]] of newer) {
      const old = this.#sites.get(site) || [0, 0, 0];
      this.#sites.set(site, [old[0] + opens, old[1] + bytes, Math.max(old[2], last)]);
    }
  }
}

// A block covers the website and every address inside it.
function matchBlock(blocks, host) {
  const parts = String(host).toLowerCase().replace(/\.$/, '').split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const name = parts.slice(i).join('.');
    if (blocks.has(name)) return name;
  }
  return '';
}

module.exports = { NO_NAME, SiteLog, matchBlock, nameInHello, siteOf };
