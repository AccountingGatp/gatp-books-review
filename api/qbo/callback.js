// GET /api/qbo/callback?code&state&realmId -> Intuit redirects here after the user approves.
// Answers with a small page that tells the app (opener window) and closes itself.
import { query, cookies, appendCookie, cookieString } from '../../lib/http.js';
import { readSession } from '../../lib/session.js';
import { verify } from '../../lib/secrets.js';
import { exchangeCode } from '../../lib/qbo.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(res, ok, title, text, data) {
  res.statusCode = ok ? 200 : 400;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const payload = JSON.stringify({ type: 'qbo-connect', ok, ...(data || {}), message: text }).replace(/</g, '\\u003c');
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:40px 24px;max-width:560px}h1{font-size:24px;margin:0 0 8px}a{color:inherit}</style></head>
<body><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/">Back to Books review</a></p>
<script>(function(){var m=${payload};var told=false;
try{var bc=new BroadcastChannel('gatp-qbo');bc.postMessage(m);told=true}catch(e){}
try{if(window.opener&&window.opener.location.origin===location.origin){window.opener.postMessage(m,location.origin);told=true}}catch(e){}
if(told)setTimeout(function(){try{window.close()}catch(e){}},${ok ? 800 : 5000})})()</script>
</body></html>`);
}

export default async function handler(req, res) {
  const q = query(req);
  appendCookie(res, cookieString(req, 'qbo_state', '', 0));
  try {
    if (!readSession(req)) return page(res, false, 'Sign in first', 'Your session has ended. Sign in to Books review and connect the company again.');
    if (q.error) return page(res, false, 'Connection cancelled', `QuickBooks did not connect (${q.error}${q.error_description ? ': ' + q.error_description : ''}).`);
    const st = verify(q.state);
    const nonce = cookies(req).qbo_state;
    if (!st || !nonce || st.n !== nonce) return page(res, false, 'Connection could not be verified', 'The sign-in link expired or was opened in another browser. Start again from Connect a company.');
    if (!q.code || !q.realmId) return page(res, false, 'Connection incomplete', 'Intuit did not return a company. Start again from Connect a company.');
    const conn = await exchangeCode(req, q.code, q.realmId);
    return page(res, true, 'QuickBooks connected', `${conn.name || 'The company'} is connected. You can close this window.`, { realmId: conn.realmId, name: conn.name || '' });
  } catch (e) {
    console.error(e);
    return page(res, false, 'Connection failed', (e && e.message) || 'Unknown error.');
  }
}
