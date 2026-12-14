// QuickBooks Online: OAuth 2.0, token storage/refresh, and authenticated API calls.
import { HttpError, origin } from './http.js';
import { getConn, saveConn, listConns, deleteConn, acquireLock, releaseLock } from './store.js';
import { seal, open, randomId } from './secrets.js';

const MINOR = process.env.QBO_MINOR_VERSION || '75';

// Tolerates spaces, quotes and capitals pasted into the Vercel setting ("Production", ' production ').
export function qboEnv() {
  const v = String(process.env.QBO_ENVIRONMENT || '').trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
  return v === 'production' || v === 'prod' || v === 'live' ? 'production' : 'sandbox';
}
const SCOPE = 'com.intuit.quickbooks.accounting';

export function config(req) {
  const clientId = process.env.QBO_CLIENT_ID;
  const clientSecret = process.env.QBO_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new HttpError(500, 'QBO_CLIENT_ID and QBO_CLIENT_SECRET are not set. Add them in the Vercel project environment variables, then redeploy.', 'config');
  }
  const env = qboEnv();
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

// One list of connections for both Intuit environments; each company remembers its own API server.
const STORE = 'qbo';
const K = () => ({
  env: STORE,
  lock: realm => `qbo:lock:${realm}`,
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
  const prev = (await getConn(k.env, realmId)) || {};
  const conn = { ...prev, realmId, env: c.env, apiBase: prev.apiBase || c.apiBase, connectedAt: prev.connectedAt || Date.now(), ...tokenFields(j) };
  await saveConn(k.env, realmId, conn);
  // Company name for the picker. Not fatal if it fails.
  try {
    const info = await qboGet(req, realmId, `companyinfo/${realmId}`);
    const ci = info.CompanyInfo || {};
    conn.name = ci.CompanyName || ci.LegalName || `Company ${realmId}`;
    conn.country = ci.Country || '';
    await saveConn(k.env, realmId, { ...(await getConn(k.env, realmId)), name: conn.name, country: conn.country });
  } catch (e) {
    console.error('companyinfo after connect failed', e && e.message);
  }
  return conn;
}

export async function listConnections(req) {
  const c = config(req);
  const k = K(c.env);
  const out = [];
  for (const x of await listConns(k.env)) {
    out.push({
      realmId: x.realmId,
      name: x.name || `Company ${x.realmId}`,
      env: x.env,
      connectedAt: x.connectedAt || null,
      needsReconnect: !!x.needsReconnect,
      live: x.apiBase ? !/sandbox/.test(x.apiBase) : c.env === 'production',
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
  const x = await getConn(k.env, realmId);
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
  await deleteConn(k.env, realmId);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function refreshNow(c, k, realmId) {
  const conn = await getConn(k.env, realmId);
  if (!conn) throw new HttpError(404, 'This company is not connected.', 'not_connected');
  try {
    const j = await tokenCall(c, { grant_type: 'refresh_token', refresh_token: open(conn.refresh) });
    const next = { ...conn, ...tokenFields(j, conn) };
    await saveConn(k.env, realmId, next);
    return next;
  } catch (e) {
    if (e.intuitCode === 'invalid_grant') {
      await saveConn(k.env, realmId, { ...conn, needsReconnect: true });
      throw new HttpError(409, `The QuickBooks connection for ${conn.name || realmId} has expired or was revoked. Connect the company again.`, 'reconnect');
    }
    throw e;
  }
}

// Returns a valid access token, refreshing it under a short lock so parallel
// requests do not race on Intuit's rotating refresh token.
async function accessToken(c, realmId, force = false) {
  const k = K(c.env);
  let conn = await getConn(k.env, realmId);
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
  if (await acquireLock(lockKey, me, 20000)) {
    try {
      conn = await getConn(k.env, realmId);
      if (newer(conn)) return open(conn.access);
      conn = await refreshNow(c, k, realmId);
      return open(conn.access);
    } finally {
      await releaseLock(lockKey, me).catch(() => {});
    }
  }
  for (let i = 0; i < 30; i++) {
    await sleep(400);
    conn = await getConn(k.env, realmId);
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

const HOSTS = { production: 'https://quickbooks.api.intuit.com', sandbox: 'https://sandbox-quickbooks.api.intuit.com' };
const otherHost = base => (base === HOSTS.sandbox ? HOSTS.production : HOSTS.sandbox);
const isWrongServer = (status, j) => status === 403 && /ApplicationAuthorizationFailed|003100|"code":"3100"/i.test(JSON.stringify(j || {}));

// Production keys + sandbox server (or the reverse) gives 403 ApplicationAuthorizationFailed.
// When that happens we try the other Intuit server once and remember the one that works
// for this company, so a wrong QBO_ENVIRONMENT setting does not break the app.
export async function qboGet(req, realmId, path, params = {}) {
  const c = config(req);
  if (!/^\d{1,30}$/.test(String(realmId))) throw new HttpError(400, 'Invalid company id.', 'bad_realm');
  const fixedBase = !!process.env.QBO_API_BASE;
  const conn0 = await getConn(STORE, realmId);
  let base = fixedBase ? c.apiBase : (conn0 && conn0.apiBase) || c.apiBase;
  let switched = false;
  const url = () => {
    const u = new URL(`${base}/v3/company/${realmId}/${path}`);
    for (const [a, b] of Object.entries(params)) if (b !== undefined && b !== null && b !== '') u.searchParams.set(a, String(b));
    u.searchParams.set('minorversion', MINOR);
    return u;
  };

  let token = await accessToken(c, realmId);
  for (let attempt = 0; attempt < 5; attempt++) {
    let r;
    try {
      r = await fetch(url(), { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    } catch (e) {
      if (attempt < 2) { await sleep(800); continue; }
      throw new HttpError(502, 'QuickBooks could not be reached: ' + (e && e.message || 'network error'), 'qbo_network');
    }
    const tid = r.headers.get('intuit_tid') || '';
    if (r.status === 401 && attempt === 0) { token = await accessToken(c, realmId, true); continue; }
    if (r.status === 429 && attempt < 3) { await sleep(1500 * (attempt + 1)); continue; }
    if (r.status >= 500 && attempt < 2) { await sleep(1000); continue; }
    const j = await r.json().catch(() => null);
    if (!fixedBase && !switched && isWrongServer(r.status, j)) {
      switched = true;
      base = otherHost(base);
      continue;
    }
    if (!r.ok || !j || j.Fault || j.fault) {
      const msg = faultMessage(j, r.status);
      if (isWrongServer(r.status, j)) {
        throw new HttpError(403, 'QuickBooks refused access to this company (ApplicationAuthorizationFailed). Connect the company again, signing in to Intuit as an admin of that company. If it still fails, check that QBO_CLIENT_ID and QBO_CLIENT_SECRET in Vercel are the Production keys.', 'qbo_access', { intuit_tid: tid });
      }
      const status = r.status === 401 ? 409 : r.status === 403 ? 403 : r.status === 429 ? 429 : 502;
      throw new HttpError(status, `QuickBooks returned an error: ${msg}`, r.status === 401 ? 'reconnect' : 'qbo', { intuit_tid: tid });
    }
    if (!fixedBase && (!conn0 || conn0.apiBase !== base)) {
      const latest = await getConn(STORE, realmId);
      if (latest) await saveConn(STORE, realmId, { ...latest, apiBase: base });
    }
    return j;
  }
  throw new HttpError(502, 'QuickBooks did not answer after several tries.', 'qbo');
}

// Keep the stored company name current (it can be missing if the first lookup failed).
export async function rememberName(req, realmId, name) {
  const c = config(req);
  const x = await getConn(STORE, realmId);
  if (x && name && x.name !== name) await saveConn(STORE, realmId, { ...x, name });
}
