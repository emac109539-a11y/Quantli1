// =============================================================================
// Quantli backend — shared library for Cloudflare Pages Functions.
// No secrets ever reach the browser; every upstream key comes from env bindings.
// Underscore-prefixed files are NOT routed by Pages, so this is import-only.
// =============================================================================

export const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };
export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}
export function err(code, message, status = 400, extra = {}) {
  return new Response(JSON.stringify({ error: { code, message } }), { status, headers: { ...JSON_HEADERS, ...extra } });
}
export class HttpError extends Error { constructor(code, message, status) { super(message); this.code = code; this.status = status || 400; } }

// Wrap a handler: HttpError -> JSON with its status, anything else -> 500 JSON.
export function handler(fn) {
  return async (context) => {
    try { return await fn(context); }
    catch (e) {
      if (e instanceof HttpError) return err(e.code, e.message, e.status);
      return err('SERVER_ERROR', 'Unexpected server error.', 500);
    }
  };
}

// ---- buffer / hex utils ----
export function bufToHex(buf) { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join(''); }
export function hexToBuf(hex) { const a = new Uint8Array(hex.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(hex.substr(i * 2, 2), 16); return a; }
export function b64url(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
export function constEq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

// ---- password hashing (PBKDF2 via Web Crypto) ----
export async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const salt = saltHex ? hexToBuf(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256);
  return { salt: bufToHex(salt), hash: bufToHex(bits) };
}
export async function verifyPassword(password, saltHex, hashHex) {
  const { hash } = await hashPassword(password, saltHex);
  return constEq(hash, hashHex);
}

// ---- sessions (httpOnly secure cookie, stored in D1) ----
const SESSION_DAYS = 30;
export function parseCookies(req) {
  const out = {}; (req.headers.get('Cookie') || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
export function sessionCookie(token) { return `session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`; }
export function clearCookie() { return 'session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0'; }
export async function createSession(env, userId) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)')
    .bind(token, userId, Date.now() + SESSION_DAYS * 86400 * 1000).run();
  return token;
}
export async function getSessionUser(context) {
  const token = parseCookies(context.request)['session'];
  if (!token) return null;
  return await context.env.DB.prepare(
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?'
  ).bind(token, Date.now()).first() || null;
}
export async function requireUser(context) {
  const u = await getSessionUser(context);
  if (!u) throw new HttpError('UNAUTHENTICATED', 'Please sign in.', 401);
  return u;
}
// Server-side Pro lock — keeps Pro features closed unless the subscription is active/trialing.
export async function requirePro(context) {
  const u = await requireUser(context);
  if (u.subscription_status !== 'active' && u.subscription_status !== 'trialing')
    throw new HttpError('UPGRADE_REQUIRED', 'A Pro subscription is required for this feature.', 402);
  return u;
}
export function publicUser(u) {
  return { id: u.id, email: u.email, plan: u.plan || 'free', subscriptionStatus: u.subscription_status || 'inactive', createdAt: u.created_at };
}

// =============================================================================
// INDICATOR MATH — signals are computed server-side from real OHLCV.
// =============================================================================
export function sma(v, p) { if (v.length < p) return null; let s = 0; for (let i = v.length - p; i < v.length; i++) s += v[i]; return s / p; }
export function rsi(c, p = 14) { if (c.length < p + 1) return null; let g = 0, l = 0; for (let i = c.length - p; i < c.length; i++) { const d = c[i] - c[i - 1]; if (d >= 0) g += d; else l -= d; } const ag = g / p, al = l / p; if (al === 0) return 100; return 100 - 100 / (1 + ag / al); }
export function stdev(a) { if (a.length < 2) return 0; const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); }
export function pct(a, b) { return b ? (a - b) / b * 100 : 0; }
export function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function scoreLabel(s) {
  if (s >= 72) return { text: 'Overbought-leaning context', tone: 'warn' };
  if (s >= 56) return { text: 'Firm technical posture', tone: 'up' };
  if (s >= 44) return { text: 'Balanced context', tone: 'neutral' };
  if (s >= 28) return { text: 'Soft technical posture', tone: 'down' };
  return { text: 'Oversold-leaning context', tone: 'warn' };
}
const money = n => n == null ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const DISCLAIMER = 'Quantli provides educational market context and data — not financial advice. Nothing here is a recommendation to buy, sell, or hold any security. Markets carry risk; do your own research.';

// candles ascending: [{ t,o,h,l,c,v }]
export function computeSignal(symbol, candles, providerName, asOf) {
  const closes = candles.map(c => c.c), vols = candles.map(c => c.v || 0);
  const last = closes[closes.length - 1];
  const sma50 = sma(closes, 50), sma200 = sma(closes, 200), r = rsi(closes, 14);
  const rets = []; for (let i = 1; i < closes.length; i++) rets.push((closes[i] - closes[i - 1]) / closes[i - 1]);
  const vol20 = stdev(rets.slice(-20)) * Math.sqrt(252) * 100;
  const mom = pct(last, closes[closes.length - 21] ?? closes[0]);
  const avgVol = sma(vols, 20) || vols[vols.length - 1] || 1;
  const volRel = (vols[vols.length - 1] || 0) / avgVol;
  const comps = [];
  let trend = 50; if (sma50 && sma200) trend = 50 + clamp(pct(last, sma50), -10, 10) * 2.5 + (sma50 > sma200 ? 8 : -8);
  comps.push({ name: 'Trend vs moving avgs', raw: sma50 ? ('+' + pct(last, sma50).toFixed(1) + '% vs 50-DMA') : 'n/a', score: clamp(trend, 0, 100), interp: sma50 && sma200 ? (sma50 > sma200 ? 'Price above a rising mid-term average' : 'Price below mid-term average') : 'Insufficient history' });
  comps.push({ name: 'Momentum (RSI-14)', raw: r != null ? r.toFixed(0) : 'n/a', score: clamp(r ?? 50, 0, 100), interp: r == null ? 'n/a' : (r > 70 ? 'Overbought territory' : r < 30 ? 'Oversold territory' : 'Neutral momentum') });
  comps.push({ name: '1-month change', raw: (mom >= 0 ? '+' : '') + mom.toFixed(1) + '%', score: clamp(50 + mom * 1.5, 0, 100), interp: mom > 8 ? 'Strong recent run-up' : mom < -8 ? 'Notable recent drawdown' : 'Roughly flat over the month' });
  comps.push({ name: 'Realized volatility (20d)', raw: vol20.toFixed(0) + '%', score: clamp(100 - vol20, 0, 100), interp: vol20 > 50 ? 'Elevated volatility' : vol20 < 20 ? 'Calm price action' : 'Moderate volatility' });
  comps.push({ name: 'Volume vs 20d avg', raw: volRel.toFixed(2) + 'x', score: clamp(50 + (volRel - 1) * 40, 0, 100), interp: volRel > 1.5 ? 'Unusually heavy volume' : volRel < 0.6 ? 'Light participation' : 'Typical volume' });
  const w = [0.28, 0.26, 0.18, 0.16, 0.12];
  const score = Math.round(comps.reduce((a, c, i) => a + c.score * w[i], 0));
  const src = providerName || 'Market data provider';
  const citations = [
    { label: 'Last close', value: money(last), source: src, asOf },
    sma50 ? { label: '50-day SMA', value: money(sma50), source: 'Computed from OHLCV', asOf } : null,
    sma200 ? { label: '200-day SMA', value: money(sma200), source: 'Computed from OHLCV', asOf } : null,
    r != null ? { label: 'RSI(14)', value: r.toFixed(1), source: 'Computed from OHLCV', asOf } : null,
    { label: 'Realized vol (20d, ann.)', value: vol20.toFixed(1) + '%', source: 'Computed from OHLCV', asOf },
    { label: 'Volume vs 20d avg', value: volRel.toFixed(2) + 'x', source: 'Computed from OHLCV', asOf },
  ].filter(Boolean);
  return { symbol, asOf, score, label: scoreLabel(score), components: comps.map((c, i) => ({ ...c, weight: w[i] })), citations, disclaimer: DISCLAIMER };
}

// =============================================================================
// MARKET DATA PROVIDER ADAPTER
// Example wiring uses Financial Modeling Prep. Swap the endpoints for your
// provider of choice — the rest of the app only depends on the shapes below.
// =============================================================================
const FMP = 'https://financialmodelingprep.com';
export function providerName() { return 'Financial Modeling Prep'; }
function needKey(env) { if (!env.MARKET_API_KEY) throw new HttpError('SERVER_ERROR', 'Market data provider not configured.', 503); return env.MARKET_API_KEY; }
async function fmp(env, path) {
  const url = `${FMP}${path}${path.includes('?') ? '&' : '?'}apikey=${needKey(env)}`;
  const r = await fetch(url, { cf: { cacheTtl: 30 } });
  if (!r.ok) throw new HttpError('SERVER_ERROR', 'Upstream market-data error.', 502);
  return r.json();
}
export async function fetchQuotes(env, symbols) {
  const list = await fmp(env, `/api/v3/quote/${symbols.map(encodeURIComponent).join(',')}`);
  return (list || []).map(q => ({ symbol: q.symbol, name: q.name, price: q.price, prevClose: q.previousClose, change: q.change, changePct: q.changesPercentage, currency: 'USD', marketState: '—', asOf: new Date().toISOString(), source: providerName() }));
}
export async function fetchCandles(env, symbol, limit = 260) {
  const data = await fmp(env, `/api/v3/historical-price-full/${encodeURIComponent(symbol)}?timeseries=${limit}`);
  const hist = (data && data.historical) || [];
  return hist.slice().reverse().map(d => ({ t: new Date(d.date).getTime(), o: d.open, h: d.high, l: d.low, c: d.close, v: d.volume }));
}
export async function fetchNews(env, symbols, limit = 20) {
  const q = symbols && symbols.length ? `?tickers=${symbols.map(encodeURIComponent).join(',')}&limit=${limit}` : `?limit=${limit}`;
  const list = await fmp(env, `/api/v3/stock_news${q}`);
  return (list || []).map(n => ({ title: n.title, source: n.site, url: n.url, symbols: n.symbol ? [n.symbol] : [], sentiment: 'neutral', publishedAt: new Date(n.publishedDate).toISOString() }));
}
export async function fetchEconomic(env) {
  const list = await fmp(env, '/api/v3/economic_calendar');
  return (list || []).slice(0, 30).map((e, i) => ({ id: 'e' + i, title: e.event, country: e.country, importance: e.impact === 'High' ? 3 : e.impact === 'Medium' ? 2 : 1, time: (e.date || '').slice(11, 16) || '—', forecast: e.estimate ?? '—', previous: e.previous ?? '—', actual: e.actual ?? null }));
}
export async function fetchEarnings(env) {
  const list = await fmp(env, '/api/v3/earning_calendar');
  return (list || []).slice(0, 30).map((e, i) => ({ id: 'r' + i, symbol: e.symbol, company: e.symbol, date: e.date, epsEstimate: e.epsEstimated ?? '—', revenueEstimate: e.revenueEstimated ? ('$' + (e.revenueEstimated / 1e9).toFixed(1) + 'B') : '—' }));
}

// =============================================================================
// STRIPE (REST over fetch — no SDK / node compat needed)
// =============================================================================
const STRIPE = 'https://api.stripe.com';
function stripeKey(env) { if (!env.STRIPE_SECRET_KEY) throw new HttpError('SERVER_ERROR', 'Stripe is not configured.', 503); return env.STRIPE_SECRET_KEY; }
function form(obj) {
  const p = new URLSearchParams();
  const add = (k, v) => { if (v == null) return; if (typeof v === 'object') { for (const kk in v) add(`${k}[${kk}]`, v[kk]); } else p.append(k, v); };
  for (const k in obj) add(k, obj[k]);
  return p;
}
export async function stripe(env, path, params) {
  const r = await fetch(`${STRIPE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${stripeKey(env)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params ? form(params) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw new HttpError('SERVER_ERROR', data?.error?.message || 'Stripe error.', 502);
  return data;
}
// Verify Stripe webhook signatures (the v1 scheme) with Web Crypto HMAC-SHA256.
export async function verifyStripeSig(payload, sigHeader, secret) {
  if (!sigHeader || !secret) return false;
  const parts = Object.fromEntries(sigHeader.split(',').map(kv => kv.split('=')));
  const t = parts.t, v1 = parts.v1; if (!t || !v1) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${t}.${payload}`));
  return constEq(bufToHex(mac), v1);
}
