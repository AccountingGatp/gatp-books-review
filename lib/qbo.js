// QuickBooks Online: OAuth 2.0, token storage/refresh, and authenticated API calls.
import { HttpError, origin } from './http.js';
import { redis, getJSON, setJSON } from './store.js';
import { seal, open, randomId } from './secrets.js';

const MINOR = process.env.QBO_MINOR_VERSION || '75';
const SCOPE = 'com.intuit.quickbooks.accounting';

export function config(req) {
  const clientId = process.env.QBO_CLIENT_ID;
  const clientSecret = process.env.QBO_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new HttpError(500, 'QBO_CLIENT_ID and QBO_CLIENT_SECRET are not set. Add them in the Vercel project environment variables, then redeploy.', 'config');
  }
  const env = String(process.env.QBO_ENVIRONMENT || 'sandbox').toLowerCase() === 'production' ? 'production' : 'sandbox';
  return {
    clientId,
    clientSecret,
    env,
    apiBase: process.env.QBO_API_BASE || (env === 'production' ? 'https://quickbooks.api.intuit.com' : 'https://sandbox-quickbooks.api.intuit.com'),
    authUrl: process.env.QBO_AUTH_URL || 'https://appcenter.intuit.com/connect/oauth2',
    tokenUrl: process.env.QBO_TOKEN_URL || 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
    revokeUrl: process.env.QBO_REVOKE_URL || 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke',
    redirectUri: process.env.QBO_REDIRECT_URI || (req ? origin(req) + '/api/qbo/callback' : ''),
  };
}

const K = env => ({
  conn: realm => `qbo:${env}:conn:${realm}`,
  list: `qbo:${env}:conns`,
  lock: realm => `qbo:${env}:lock:${realm}`,
});

export function authorizeUrl(req, state) {
  const c = config(req);
  const u = new URL(c.authUrl);
  u.searchParams.set('client_id', c.clientId);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPE);
  u.searchParams.set('redirect_uri', c.redirectUri);
  u.searchParams.set('state', state);
  return u.toString();
}

async function tokenCall(c, form) {
  const basic = Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64');
  let r;
  try {
    r = await fetch(c.tokenUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'x-include-refresh-token-hard-expires-in': 'true',
      },
      body: new URLSearchParams(form).toString(),
    });
  } catch (e) {
    throw new HttpError(502, 'Intuit sign-in service could not be reached: ' + (e && e.message || 'network error'), 'intuit_network');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = j.error || String(r.status);
    const err = new HttpError(code === 'invalid_grant' ? 409 : 502, `Intuit refused the token request (${code}${j.error_description ? ': ' + j.error_description : ''}).`, code === 'invalid_grant' ? 'reconnect' : 'intuit_token');
    err.intuitCode = code;
    throw err;
  }
  return j;
}

function tokenFields(j, prev = {}) {
  const now = Date.now();
  return {
    access: seal(j.access_token),
    accessExp: now + (Number(j.expires_in) || 3600) * 1000,
    refresh: seal(j.refresh_token),
    refreshExp: j.x_refresh_token_expires_in ? now + Number(j.x_refresh_token_expires_in) * 1000 : (prev.refreshExp || null),
    refreshHardExp: j.x_refresh_token_hard_expires_in ? now + Number(j.x_refresh_token_hard_expires_in) * 1000 : (prev.refreshHardExp || null),
    updatedAt: now,
    needsReconnect: false,
  };
}

export async function exchangeCode(req, code, realmId) {
  const c = config(req);
  const j = await tokenCall(c, { grant_type: 'authorization_code', code, redirect_uri: c.redirectUri });
  const k = K(c.env);
  const prev = (await getJSON(k.conn(realmId))) || {};
  const conn = { ...prev, realmId, env: c.env, connectedAt: prev.connectedAt || Date.now(), ...tokenFields(j) };
  await setJSON(k.conn(realmId), conn);
  await redis('SADD', k.list, realmId);
  // Company name for the picker. Not fatal if it fails.
  try {
    const info = await qboGet(req, realmId, `companyinfo/${realmId}`);
    const ci = info.CompanyInfo || {};
    conn.name = ci.CompanyName || ci.LegalName || `Company ${realmId}`;
    conn.country = ci.Country || '';
    await setJSON(k.conn(realmId), { ...(await getJSON(k.conn(realmId))), name: conn.name, country: conn.country });
  } catch (e) {
    console.error('companyinfo after connect failed', e && e.message);
  }
  return conn;
}

export async function listConnections(req) {
  const c = config(req);
  const k = K(c.env);
  const ids = (await redis('SMEMBERS', k.list)) || [];
  const out = [];
  for (const id of ids) {
    const x = await getJSON(k.conn(id));
    if (!x) { await redis('SREM', k.list, id); continue; }
    out.push({
      realmId: x.realmId,
      name: x.name || `Company ${x.realmId}`,
      env: x.env,
      connectedAt: x.connectedAt || null,
      needsReconnect: !!x.needsReconnect,
      refreshExpiresAt: x.refreshExp || null,
      refreshHardExpiresAt: x.refreshHardExp || null,
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return { env: c.env, companies: out };
}

export async function disconnect(req, realmId) {
  const c = config(req);
  const k = K(c.env);
  const x = await getJSON(k.conn(realmId));
  if (x && x.refresh) {
    try {
      const basic = Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64');
      await fetch(c.revokeUrl, {
        method: 'POST',
        headers: { Authorization: `Basic ${basic}`, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: open(x.refresh) }),
      });
    } catch (e) {
      console.error('revoke failed', e && e.message);
    }
  }
  await redis('DEL', k.conn(realmId));
  await redis('SREM', k.list, realmId);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function refreshNow(c, k, realmId) {
  const conn = await getJSON(k.conn(realmId));
  if (!conn) throw new HttpError(404, 'This company is not connected.', 'not_connected');
  try {
    const j = await tokenCall(c, { grant_type: 'refresh_token', refresh_token: open(conn.refresh) });
    const next = { ...conn, ...tokenFields(j, conn) };
    await setJSON(k.conn(realmId), next);
    return next;
  } catch (e) {
    if (e.intuitCode === 'invalid_grant') {
      await setJSON(k.conn(realmId), { ...conn, needsReconnect: true });
      throw new HttpError(409, `The QuickBooks connection for ${conn.name || realmId} has expired or was revoked. Connect the company again.`, 'reconnect');
    }
    throw e;
  }
}

// Returns a valid access token, refreshing it under a short lock so parallel
// requests do not race on Intuit's rotating refresh token.
async function accessToken(c, realmId, force = false) {
  const k = K(c.env);
  let conn = await getJSON(k.conn(realmId));
  if (!conn) throw new HttpError(404, 'This company is not connected. Use Connect a company first.', 'not_connected');
  if (conn.needsReconnect) throw new HttpError(409, `The QuickBooks connection for ${conn.name || realmId} has expired. Connect the company again.`, 'reconnect');
  const fresh = x => x.accessExp - Date.now() > 120_000;
  const usable = x => x.accessExp - Date.now() > 10_000;
  if (!force && fresh(conn)) return open(conn.access);
  // Version of the tokens we judged stale; any newer version was refreshed by another request.
  const seen = conn.updatedAt || 0;
  const newer = x => x && !x.needsReconnect && (x.updatedAt || 0) > seen && usable(x);

  const lockKey = k.lock(realmId);
  const me = randomId(8);
  const got = await redis('SET', lockKey, me, 'NX', 'PX', '20000');
  if (got === 'OK') {
    try {
      conn = await getJSON(k.conn(realmId));
      if (newer(conn)) return open(conn.access);
      conn = await refreshNow(c, k, realmId);
      return open(conn.access);
    } finally {
      const cur = await redis('GET', lockKey).catch(() => null);
      if (cur === me) await redis('DEL', lockKey).catch(() => {});
    }
  }
  for (let i = 0; i < 30; i++) {
    await sleep(400);
    conn = await getJSON(k.conn(realmId));
    if (conn && conn.needsReconnect) throw new HttpError(409, 'The QuickBooks connection has expired. Connect the company again.', 'reconnect');
    if (newer(conn)) return open(conn.access);
  }
  throw new HttpError(503, 'QuickBooks sign-in is busy refreshing. Try again in a moment.', 'busy');
}

function faultMessage(j, status) {
  const errs = j && j.Fault && j.Fault.Error;
  if (Array.isArray(errs) && errs.length) {
    return errs.map(e => [e.Message, e.Detail].filter(Boolean).join(': ')).join(' | ');
  }
  if (j && j.fault && j.fault.error) return j.fault.error.map(e => e.message || e.detail).join(' | ');
  return `HTTP ${status}`;
}

export async function qboGet(req, realmId, path, params = {}) {
  const c = config(req);
  if (!/^\d{1,30}$/.test(String(realmId))) throw new HttpError(400, 'Invalid company id.', 'bad_realm');
  const u = new URL(`${c.apiBase}/v3/company/${realmId}/${path}`);
  for (const [a, b] of Object.entries(params)) if (b !== undefined && b !== null && b !== '') u.searchParams.set(a, String(b));
  u.searchParams.set('minorversion', MINOR);

  let token = await accessToken(c, realmId);
  for (let attempt = 0; attempt < 4; attempt++) {
    let r;
    try {
      r = await fetch(u, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    } catch (e) {
      if (attempt < 2) { await sleep(800); continue; }
      throw new HttpError(502, 'QuickBooks could not be reached: ' + (e && e.message || 'network error'), 'qbo_network');
    }
    const tid = r.headers.get('intuit_tid') || '';
    if (r.status === 401 && attempt === 0) { token = await accessToken(c, realmId, true); continue; }
    if (r.status === 429 && attempt < 3) { await sleep(1500 * (attempt + 1)); continue; }
    if (r.status >= 500 && attempt < 2) { await sleep(1000); continue; }
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.Fault) {
      const msg = faultMessage(j, r.status);
      const status = r.status === 401 ? 409 : r.status === 403 ? 403 : r.status === 429 ? 429 : 502;
      throw new HttpError(status, `QuickBooks returned an error: ${msg}`, r.status === 401 ? 'reconnect' : 'qbo', { intuit_tid: tid });
    }
    return j;
  }
  throw new HttpError(502, 'QuickBooks did not answer after several tries.', 'qbo');
}
