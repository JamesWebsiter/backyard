// Backyard-Push: kleiner Relay für Web Push (Cloudflare Worker, Gratis-Plan).
// Speichert Abos in D1, schickt Push mit VAPID + aes128gcm (RFC 8291),
// und läutet per Cron 3 und 1 Minute vor jedem Start bei der Crew.

const ALLOW = [/^https:\/\/jameswebsiter\.github\.io$/, /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/];
const ROLES = ['crew', 'runner'];
const H = 3600e3;
const MAX_SUBS = 30;        // Abos pro Team
const MAX_JOBS = 100;       // geplante Nachrichten pro Team
const MAX_TITLE = 80, MAX_BODY = 400;
const TEAM_RX = /^[0-9a-f]{64}$/;

const enc = new TextEncoder();
const b64u = buf => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - s.length % 4) % 4); const r = atob(s), o = new Uint8Array(r.length); for (let i = 0; i < r.length; i++) o[i] = r.charCodeAt(i); return o; };
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);

/* ---------- VAPID (ES256-JWT) ---------- */
let vapidKey = null;
async function vapidAuth(env, endpoint) {
  if (!vapidKey) {
    const pub = unb64u(env.VAPID_PUBLIC);
    vapidKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: env.VAPID_PRIVATE.trim(), x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), ext: true },
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  }
  const aud = new URL(endpoint).origin;
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const p = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT || 'https://jameswebsiter.github.io/backyard/' })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapidKey, enc.encode(h + '.' + p));
  return `vapid t=${h}.${p}.${b64u(sig)}, k=${env.VAPID_PUBLIC.trim()}`;
}

/* ---------- Inhalt verschlüsseln (aes128gcm, RFC 8291) ---------- */
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
export async function encrypt(p256dh, auth, text) {
  const ua = unb64u(p256dh), sec = unb64u(auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(sec, shared, cat(enc.encode('WebPush: info\0'), ua, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // 4096
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

async function pushOne(env, s, msg) {
  const body = await encrypt(s.p256dh, s.auth, JSON.stringify(msg));
  const r = await fetch(s.endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidAuth(env, s.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '600', Urgency: 'high' },
    body
  });
  if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM subs WHERE endpoint=?').bind(s.endpoint).run();
  return r.status;
}

// An alle Geräte einer Rolle im Team (oder nur an ein Gerät: only = endpoint)
async function deliver(env, team, role, title, body, tag, only) {
  const t = Date.now(), msg = { title, body, tag: tag || 'byu', t };
  await env.DB.prepare('INSERT INTO last(team,role,title,body,tag,t) VALUES(?,?,?,?,?,?) ON CONFLICT(team,role) DO UPDATE SET title=excluded.title,body=excluded.body,tag=excluded.tag,t=excluded.t')
    .bind(team, role, title, body, msg.tag, t).run();
  const q = only ? env.DB.prepare('SELECT * FROM subs WHERE team=? AND role=? AND endpoint=?').bind(team, role, only)
    : env.DB.prepare('SELECT * FROM subs WHERE team=? AND role=?').bind(team, role);
  const { results } = await q.all();
  const st = await Promise.all(results.map(s => pushOne(env, s, msg).catch(e => 'err:' + e.message)));
  return st;
}

/* ---------- Cron: geplante Nachrichten + Startglocke ---------- */
async function tick(env, now = Date.now()) {
  const { results: jobs } = await env.DB.prepare('SELECT * FROM jobs WHERE at<=? ORDER BY at LIMIT 200').bind(now).all();
  for (const j of jobs) {
    await env.DB.prepare('DELETE FROM jobs WHERE id=? AND team=?').bind(j.id, j.team).run();
    if (now - j.at < 15 * 60e3) await deliver(env, j.team, j.role, j.title, j.body, j.tag).catch(() => {});
  }
  // Laufende Rennen: Start in der Vergangenheit, kein Ende, nicht älter als 7 Tage. Pro Team nur das neueste.
  const { results: rs } = await env.DB.prepare('SELECT * FROM races WHERE start<=? AND (end IS NULL OR end=0) AND start>? ORDER BY start DESC').bind(now, now - 7 * 24 * H).all();
  const seen = new Set();
  for (const r of rs) {
    if (seen.has(r.team)) continue; seen.add(r.team);
    const c = Math.floor((now - r.start) / H) + 1, ns = r.start + c * H, left = ns - now;
    const m = left <= 90e3 ? 1 : left <= 210e3 ? 3 : 0;   // Cron läuft jede Minute, darum etwas Spielraum
    if (!m) continue;
    const key = `${c}:${m}`;
    if (r.sent === key || (m === 3 && r.sent === `${c}:1`)) continue;
    await env.DB.prepare('UPDATE races SET sent=? WHERE team=? AND rid=?').bind(key, r.team, r.rid).run();
    const mm = Math.max(1, Math.ceil(left / 60e3));
    await deliver(env, r.team, 'crew', `🔔 Noch ${mm} Minute${mm > 1 ? 'n' : ''} bis zum Start`, `Runde ${c + 1} startet gleich.`, 'byu-bell').catch(() => {});
  }
  await env.DB.prepare('DELETE FROM races WHERE start<?').bind(now - 30 * 24 * H).run();
}

/* ---------- HTTP ---------- */
function cors(req) {
  const o = req.headers.get('Origin') || '';
  const h = { 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
  if (ALLOW.some(rx => rx.test(o))) h['Access-Control-Allow-Origin'] = o;
  return h;
}
const json = (req, d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(req) } });

async function handle(req, env) {
  const u = new URL(req.url), p = u.pathname;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (req.method === 'GET' && p === '/') return json(req, { ok: true, app: 'backyard-push', key: env.VAPID_PUBLIC || null });
  if (req.method === 'GET' && p === '/last') {
    const team = u.searchParams.get('team') || '', role = u.searchParams.get('role') || '';
    if (!TEAM_RX.test(team) || !ROLES.includes(role)) return json(req, { error: 'bad' }, 400);
    const r = await env.DB.prepare('SELECT title,body,tag,t FROM last WHERE team=? AND role=?').bind(team, role).first();
    return json(req, r || {});
  }
  if (req.method !== 'POST') return json(req, { error: 'not found' }, 404);
  if (+(req.headers.get('Content-Length') || 0) > 8000) return json(req, { error: 'too big' }, 413);
  let d; try { d = JSON.parse((await req.text()).slice(0, 8000)); } catch { return json(req, { error: 'json' }, 400); }
  const team = String(d.team || '');
  if (!TEAM_RX.test(team)) return json(req, { error: 'team' }, 400);
  const now = Date.now();

  if (p === '/sub') {
    const s = d.sub || {}, ep = String(s.endpoint || ''), k = s.keys || {};
    if (!ROLES.includes(d.role)) return json(req, { error: 'role' }, 400);
    if (!/^https:\/\//.test(ep) || ep.length > 1000 || !k.p256dh || !k.auth || String(k.p256dh).length > 200 || String(k.auth).length > 100) return json(req, { error: 'sub' }, 400);
    const n = await env.DB.prepare('SELECT COUNT(*) n FROM subs WHERE team=? AND endpoint<>?').bind(team, ep).first();
    if (n.n >= MAX_SUBS) await env.DB.prepare('DELETE FROM subs WHERE endpoint IN (SELECT endpoint FROM subs WHERE team=? ORDER BY updated LIMIT ?)').bind(team, n.n - MAX_SUBS + 1).run();
    await env.DB.prepare('INSERT INTO subs(endpoint,team,role,p256dh,auth,updated) VALUES(?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET team=excluded.team,role=excluded.role,p256dh=excluded.p256dh,auth=excluded.auth,updated=excluded.updated')
      .bind(ep, team, d.role, String(k.p256dh), String(k.auth), now).run();
    return json(req, { ok: true });
  }
  if (p === '/unsub') {
    await env.DB.prepare('DELETE FROM subs WHERE team=? AND endpoint=?').bind(team, String(d.endpoint || '')).run();
    return json(req, { ok: true });
  }
  if (p === '/send') {
    if (!ROLES.includes(d.role)) return json(req, { error: 'role' }, 400);
    const title = clip(d.title, MAX_TITLE) || 'Backyard', body = clip(d.body, MAX_BODY), tag = clip(d.tag, 40) || 'byu';
    const at = +d.at || 0;
    if (at > now + 30e3) {
      if (at > now + 48 * H) return json(req, { error: 'at' }, 400);
      const n = await env.DB.prepare('SELECT COUNT(*) n FROM jobs WHERE team=?').bind(team).first();
      if (n.n >= MAX_JOBS) return json(req, { error: 'too many' }, 429);
      const id = clip(d.id, 60) || crypto.randomUUID();
      await env.DB.prepare('INSERT INTO jobs(id,team,role,title,body,tag,at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id,team) DO UPDATE SET role=excluded.role,title=excluded.title,body=excluded.body,tag=excluded.tag,at=excluded.at')
        .bind(id, team, d.role, title, body, tag, at).run();
      return json(req, { ok: true, scheduled: id });
    }
    const st = await deliver(env, team, d.role, title, body, tag, d.only ? String(d.only) : null);
    return json(req, { ok: true, sent: st });
  }
  if (p === '/cancel') {
    await env.DB.prepare('DELETE FROM jobs WHERE team=? AND id=?').bind(team, clip(d.id, 60)).run();
    return json(req, { ok: true });
  }
  if (p === '/race') {
    const rid = clip(d.rid, 60) || 'race', start = +d.start || 0, end = +d.end || 0;
    if (!start) return json(req, { error: 'start' }, 400);
    await env.DB.prepare('INSERT INTO races(team,rid,start,end,sent) VALUES(?,?,?,?,\'\') ON CONFLICT(team,rid) DO UPDATE SET start=excluded.start,end=excluded.end')
      .bind(team, rid, start, end || null).run();
    return json(req, { ok: true });
  }
  return json(req, { error: 'not found' }, 404);
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) { return json(req, { error: 'server', msg: String(e && e.message || e) }, 500); }
  },
  async scheduled(ev, env, ctx) { ctx.waitUntil(tick(env, ev.scheduledTime || Date.now())); }
};
