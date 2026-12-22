const fs = require('node:fs');
const path = require('node:path');

// Saves settings on this laptop. The device token is locked to the Windows account.
function createStore(file, vault) {
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.token) data.token = vault.open(data.token);
  } catch {
    data = {};
  }
  return {
    get: (key) => data[key],
    set(patch) {
      data = { ...data, ...patch };
      const saved = { ...data, token: data.token ? vault.lock(data.token) : '' };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.new`, JSON.stringify(saved));
      fs.renameSync(`${file}.new`, file);
    },
  };
}

module.exports = { createStore };
