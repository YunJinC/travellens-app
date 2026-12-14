// Optional cloud account (Supabase, free plan): e-mail login + settings synced between devices.
// The whole settings object (API keys included) is encrypted in the browser with a key derived from
// the login password, so the server only ever stores ciphertext. Forgetting the password means the
// stored copy cannot be recovered; the app then falls back to this device's settings.

export const CLOUD = {
  url: 'https://sehirihpvmqkciackfmq.supabase.co',
  key: 'sb_publishable_nhocRuVK3PNokFy9OqdPSg_4qEZBej2', // publishable: safe to ship
};

const LS = 'travellens.cloud.v1'; // { access, refresh, exp, uid, email, salt, key }
const ITER = 210000;
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const ID_DOMAIN = 'travellens.local';
/** Login names without '@' become a private pseudo e-mail; real e-mails are used as typed. */
export function toEmail(input) {
  const v = String(input).trim().toLowerCase();
  if (v.includes('@')) return v;
  if (!/^[a-z0-9._-]{3,30}$/.test(v)) throw new CloudError('아이디는 영문 소문자·숫자·. _ - 3~30자로 입력하세요 (또는 이메일)', 'id');
  return `${v}@${ID_DOMAIN}`;
}
export const shownName = (email) => (email?.endsWith(`@${ID_DOMAIN}`) ? email.slice(0, -ID_DOMAIN.length - 1) : email);

export class CloudError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

export function createCloud({ storage = globalThis.localStorage, fetchImpl = globalThis.fetch?.bind(globalThis), subtle = globalThis.crypto?.subtle, config = CLOUD } = {}) {
  const read = () => { try { return JSON.parse(storage.getItem(LS)) ?? null; } catch { return null; } };
  const write = (v) => { try { v ? storage.setItem(LS, JSON.stringify(v)) : storage.removeItem(LS); } catch { /* blocked */ } };

  async function http(path, { method = 'GET', body, token, headers = {} } = {}) {
    let res;
    try {
      res = await fetchImpl(config.url + path, {
        method,
        headers: { apikey: config.key, authorization: `Bearer ${token ?? config.key}`, 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new CloudError('서버에 연결할 수 없습니다', 'network');
    }
    let json = null;
    try { json = await res.json(); } catch { /* empty body */ }
    return { ok: res.ok, status: res.status, json };
  }

  const authError = (r) => {
    const m = r.json?.msg ?? r.json?.error_description ?? r.json?.message ?? `HTTP ${r.status}`;
    const code = r.json?.error_code ?? '';
    if (code === 'invalid_credentials') return new CloudError('이메일 또는 비밀번호가 맞지 않습니다', code);
    if (code === 'user_already_exists') return new CloudError('이미 가입된 이메일입니다. 로그인하세요', code);
    if (code === 'weak_password') return new CloudError('비밀번호가 약합니다 (8자 이상)', code);
    if (code === 'email_address_invalid') return new CloudError('이메일 형식을 확인하세요', code);
    if (r.status === 429) return new CloudError('시도가 너무 많습니다. 잠시 뒤에 다시 하세요', 'rate');
    return new CloudError(m, code);
  };

  async function derive(password, salt) {
    const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    return b64(new Uint8Array(await subtle.exportKey('raw', key)));
  }
  const importKey = (raw) => subtle.importKey('raw', unb64(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);

  async function encrypt(obj, st) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, await importKey(st.key), new TextEncoder().encode(JSON.stringify(obj)));
    return JSON.stringify({ v: 1, salt: st.salt, iv: b64(iv), ct: b64(new Uint8Array(ct)) });
  }

  async function decrypt(text, st) {
    const blob = JSON.parse(text);
    try {
      const plain = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, await importKey(st.key), unb64(blob.ct));
      return JSON.parse(new TextDecoder().decode(plain));
    } catch {
      throw new CloudError('저장된 설정을 풀 수 없습니다 (비밀번호가 바뀐 적이 있는지 확인하세요)', 'decrypt');
    }
  }

  function keep(tok, extra = {}) {
    const prev = read() ?? {};
    const st = { ...prev, ...extra, access: tok.access_token, refresh: tok.refresh_token, exp: Date.now() + (tok.expires_in ?? 3600) * 1000 - 60000, uid: tok.user?.id ?? prev.uid, email: tok.user?.email ?? prev.email };
    write(st);
    return st;
  }

  /** A valid access token, refreshing it when close to expiry. null when logged out. */
  async function token() {
    const st = read();
    if (!st?.refresh) return null;
    if (Date.now() < st.exp) return st;
    const r = await http('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: st.refresh } });
    if (r.ok) return keep(r.json);
    if (r.status === 400 || r.status === 401) { write(null); return null; } // refresh token revoked
    throw new CloudError('서버에 연결할 수 없습니다', 'network');
  }

  return {
    user: () => { const st = read(); return st?.refresh ? { email: st.email, name: shownName(st.email) } : null; },

    async signIn(email, password, { register = false } = {}) {
      email = toEmail(email);
      const r = await http(register ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
      if (!r.ok) throw authError(r);
      if (!r.json?.access_token) throw new CloudError('이메일 확인이 필요한 설정입니다. 관리자에게 문의하세요', 'confirm');
      const prev = read();
      // Keep the salt of an existing remote copy; a fresh salt is created on first upload.
      keep(r.json, { salt: undefined, key: undefined });
      const st = read();
      const row = await this.fetchRow(st);
      const salt = row ? unb64(JSON.parse(row.data).salt) : crypto.getRandomValues(new Uint8Array(16));
      write({ ...st, salt: b64(salt), key: await derive(password, salt) });
      void prev;
      return { hasRemote: !!row };
    },

    async signOut() {
      const st = read();
      write(null);
      if (st?.access) await http('/auth/v1/logout', { method: 'POST', token: st.access }).catch(() => {});
    },

    async fetchRow(st) {
      const r = await http(`/rest/v1/user_settings?user_id=eq.${st.uid}&select=data`, { token: st.access });
      if (!r.ok) throw new CloudError(r.json?.message ?? `HTTP ${r.status}`, 'rest');
      return r.json?.[0] ?? null;
    },

    /** Remote settings object, or null when nothing has been saved yet. */
    async pull() {
      const st = await token();
      if (!st) throw new CloudError('로그인이 필요합니다', 'auth');
      const row = await this.fetchRow(st);
      return row ? decrypt(row.data, st) : null;
    },

    async push(settings) {
      const st = await token();
      if (!st) throw new CloudError('로그인이 필요합니다', 'auth');
      const data = await encrypt(settings, st);
      const r = await http('/rest/v1/user_settings?on_conflict=user_id', {
        method: 'POST', token: st.access, headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
        body: { user_id: st.uid, data, updated_at: new Date().toISOString() },
      });
      if (!r.ok) throw new CloudError(r.json?.message ?? `HTTP ${r.status}`, 'rest');
    },
  };
}
