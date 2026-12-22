const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function findBrowser() {
  if (process.platform !== 'win32') return ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(fs.existsSync);
  const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  return ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe']
    .flatMap((app) => roots.map((root) => path.join(root, app)))
    .find(fs.existsSync);
}

// A separate browser profile, so work logins never mix with personal ones.
const browserArgs = (profile, port) => [
  `--user-data-dir=${profile}`,
  `--proxy-server=http://127.0.0.1:${port}`,
  '--proxy-bypass-list=<-loopback>',
  // Stops video-call features from revealing the laptop's real IP.
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-quic',
  '--no-first-run',
  '--no-default-browser-check',
];

function openBrowser(profile, port) {
  const program = findBrowser();
  if (!program) return Promise.reject(new Error('Install Google Chrome or Microsoft Edge, then try again.'));
  return new Promise((resolve, reject) => {
    const child = spawn(program, browserArgs(profile, port), { detached: true, stdio: 'ignore' });
    child.once('error', () => reject(new Error('The work browser could not be opened. Restart the laptop and try again.')));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

module.exports = { browserArgs, openBrowser };
