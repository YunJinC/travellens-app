// Optional account on the personal server: login + settings kept on the PC so every device shares them.
// Served without the server (static hosting) the app simply stays local-only.

const JSON_HEADERS = { 'content-type': 'application/json', 'x-tl': '1' };

async function call(path, { method = 'GET', body, fetchImpl = globalThis.fetch.bind(globalThis) } = {}) {
  const res = await fetchImpl(path, {
    method,
    headers: method === 'GET' ? undefined : JSON_HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  let json = null;
  try { json = await res.json(); } catch { /* not our API */ }
  return { ok: res.ok, status: res.status, json };
}

/** { available, configured, loggedIn, user } — available=false when there is no account API. */
export async function getSession() {
  try {
    const r = await call('/api/session');
    if (!r.ok || typeof r.json?.configured !== 'boolean') return { available: false };
    return { available: true, ...r.json };
  } catch {
    return { available: false };
  }
}

export async function login(user, password, { register = false } = {}) {
  const r = await call(register ? '/api/register' : '/api/login', { method: 'POST', body: { user, password } });
  if (!r.ok) throw new Error(r.json?.error ?? `HTTP ${r.status}`);
}

export async function logout() {
  await call('/api/logout', { method: 'POST', body: {} }).catch(() => {});
}

export async function pullSettings() {
  const r = await call('/api/settings');
  if (!r.ok) throw new Error(r.json?.error ?? `HTTP ${r.status}`);
  return r.json.settings;
}

export async function pushSettings(settings) {
  const r = await call('/api/settings', { method: 'PUT', body: { settings } });
  if (!r.ok) throw new Error(r.json?.error ?? `HTTP ${r.status}`);
}
