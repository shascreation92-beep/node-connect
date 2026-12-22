export async function getSettings(env, ...keys) {
  const { results } = await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN (${keys.map(() => '?').join()})`).bind(...keys).all();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

export const setSetting = (env, key, value) =>
  env.DB.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2').bind(key, String(value));

export const removeSettings = (env, ...keys) =>
  env.DB.prepare(`DELETE FROM settings WHERE key IN (${keys.map(() => '?').join()})`).bind(...keys);

// The gateway only downloads the full list again when this number changes.
export const bumpVersion = (env) => env.DB.prepare(
  `INSERT INTO settings (key, value) VALUES ('list_version', '1')
   ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
);

export const logEntry = (env, message) =>
  env.DB.prepare('INSERT INTO activity (at, text) VALUES (?, ?)').bind(Date.now(), message);
