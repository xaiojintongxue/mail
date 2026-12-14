'use strict';
const crypto = require('node:crypto');
const { db, getSetting, log } = require('./db');
const { getLang, t, periodLabel, money, siteName, LANGUAGES } = require('./i18n');
const { SHOP_TIMEZONE, amsterdamTime, amsterdamToUtc, amsterdamToday } = require('./tz');

const USER_COOKIE = 'ns_sid';
const ADMIN_COOKIE = 'ns_admin_sid';
const FLASH_COOKIE = 'ns_flash';
const LANG_COOKIE = 'lang';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = ''; }
    }
  }
  return out;
}
function sign(value) {
  return crypto.createHmac('sha256', getSetting('session_secret')).update(value).digest('base64url');
}
function signCookie(value) { return value + '.' + sign(value); }
function unsignCookie(value) {
  if (!value || !value.includes('.')) return null;
  const i = value.lastIndexOf('.');
  const raw = value.slice(0, i);
  const sig = value.slice(i + 1);
  const expected = sign(raw);
  if (sig.length !== expected.length) return null;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? raw : null;
}
function setCookie(res, name, value, opts = {}) {
  const bits = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (opts.maxAge) bits.push(`Max-Age=${opts.maxAge}`);
  if (opts.httpOnly === false) bits.splice(bits.indexOf('HttpOnly'), 1);
  if (opts.secure) bits.push('Secure');
  const existing = res.getHeader('Set-Cookie');
  const cookies = Array.isArray(existing) ? existing.slice() : existing ? [String(existing)] : [];
  cookies.push(bits.join('; '));
  res.setHeader('Set-Cookie', cookies);
}
function clearCookie(res, name) { setCookie(res, name, '', { maxAge: 0 }); }

function createSession(res, kind, refId) {
  const id = crypto.randomUUID();
  const maxAge = kind === 'admin' ? 12 * 3600 : 30 * 24 * 3600;
  db.prepare('INSERT INTO sessions (id,kind,ref_id,expires_at,created_at) VALUES (?,?,?,?,?)')
    .run(id, kind, refId, Math.floor(Date.now() / 1000) + maxAge, new Date().toISOString());
  setCookie(res, kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE, signCookie(id), {
    maxAge,
    secure: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== '0'
  });
  return id;
}
function destroySession(req, res) {
  if (req.sessionId) db.prepare('DELETE FROM sessions WHERE id=?').run(req.sessionId);
  if (req.adminSessionId) db.prepare('DELETE FROM sessions WHERE id=?').run(req.adminSessionId);
  clearCookie(res, USER_COOKIE);
  clearCookie(res, ADMIN_COOKIE);
}
function sessionMiddleware(req, res, next) {
  req.cookies = parseCookies(req.headers.cookie);
  req.lang = getLang(req);
  req.t = (key, vars) => t(req, key, vars);
  // Check user session
  const userRawId = unsignCookie(req.cookies[USER_COOKIE]);
  if (userRawId) {
    const row = db.prepare("SELECT * FROM sessions WHERE id=? AND kind='user'").get(userRawId);
    if (row && row.expires_at > Date.now() / 1000) {
      req.sessionId = userRawId;
      const maxAge = 30 * 24 * 3600;
      const nextExpiry = Math.floor(Date.now() / 1000) + maxAge;
      if (nextExpiry - row.expires_at >= 3600) {
        db.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run(nextExpiry, userRawId);
        setCookie(res, USER_COOKIE, signCookie(userRawId), { maxAge, secure: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== '0' });
      }
      req.user = db.prepare('SELECT * FROM users WHERE id=?').get(row.ref_id);
      if (req.user && req.user.status !== 'active') req.user = null;
    }
  }
  // Check admin session
  const adminRawId = unsignCookie(req.cookies[ADMIN_COOKIE]);
  if (adminRawId) {
    const row = db.prepare("SELECT * FROM sessions WHERE id=? AND kind='admin'").get(adminRawId);
    if (row && row.expires_at > Date.now() / 1000) {
      req.adminSessionId = adminRawId;
      const maxAge = 12 * 3600;
      const nextExpiry = Math.floor(Date.now() / 1000) + maxAge;
      if (nextExpiry - row.expires_at >= 3600) {
        db.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run(nextExpiry, adminRawId);
        setCookie(res, ADMIN_COOKIE, signCookie(adminRawId), { maxAge, secure: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== '0' });
      }
      req.admin = db.prepare('SELECT * FROM admins WHERE id=?').get(row.ref_id);
      if (req.admin && !req.admin.active) req.admin = null;
    }
  }
  const flashRaw = req.cookies[FLASH_COOKIE];
  if (flashRaw) {
    try { req.flash = JSON.parse(Buffer.from(flashRaw, 'base64url').toString('utf8')); } catch { req.flash = {}; }
    clearCookie(res, FLASH_COOKIE);
  } else req.flash = {};
  res.locals.req = req;
  res.locals.getSetting = getSetting;
  res.locals.db = db;
  res.locals.t = req.t;
  res.locals.lang = req.lang;
  res.locals.langs = LANGUAGES;
  res.locals.user = req.user;
  res.locals.admin = req.admin;
  res.locals.siteName = siteName(req.lang);
  res.locals.periodLabel = periodLabel(getSetting('inactivity_period'), req.lang);
  res.locals.currency = getSetting('currency') || 'EUR';
  res.locals.money = (cents) => money(cents, getSetting('currency'));
  res.locals.time = amsterdamTime; // all displayed times in Amsterdam timezone
  res.locals.flash = req.flash;
  res.locals.query = req.query;
  res.locals.parseJson = parseJson;
  // Flash-sale price is valid only inside its time window; views must use these
  // helpers instead of checking flash_active alone.
  res.locals.flashPrice = (p) => {
    const now = new Date().toISOString();
    const on = p && p.flash_active === 1 && Number(p.flash_price_cents) > 0 &&
      (!p.flash_start || p.flash_start <= now) && (!p.flash_end || p.flash_end >= now);
    return on ? p.flash_price_cents : p.price_cents;
  };
  res.locals.flashOn = (p) => {
    const now = new Date().toISOString();
    return !!(p && p.flash_active === 1 && Number(p.flash_price_cents) > 0 &&
      (!p.flash_start || p.flash_start <= now) && (!p.flash_end || p.flash_end >= now));
  };
  if (req.query.lang && LANGUAGES.includes(req.query.lang)) setCookie(res, LANG_COOKIE, req.query.lang, { maxAge: 31536000, httpOnly: false });
  next();
}
function setFlash(res, type, message) {
  const flash = { [type]: message };
  setCookie(res, FLASH_COOKIE, Buffer.from(JSON.stringify(flash)).toString('base64url'), { maxAge: 60 });
}

const buckets = new Map();
// Login brute-force protection: track failed attempts per IP + account, and
// block once a threshold is hit within the window.
const loginAttempts = new Map();
function loginAllowed(ip, account) {
  const now = Date.now();
  const key = ip + '|' + account;
  const rec = loginAttempts.get(key);
  if (rec && now < rec.reset) {
    if (rec.count >= 5) return false;
  }
  return true;
}
function recordLoginFailure(ip, account) {
  const now = Date.now();
  const key = ip + '|' + account;
  const rec = loginAttempts.get(key);
  if (!rec || now > rec.reset) {
    loginAttempts.set(key, { count: 1, reset: now + 15 * 60000 });
  } else {
    rec.count++;
  }
  // Opportunistically prune stale entries.
  if (loginAttempts.size > 5000) {
    for (const [k, v] of loginAttempts) if (v.reset < now) loginAttempts.delete(k);
  }
}
function clearLoginFailures(ip, account) {
  loginAttempts.delete(ip + '|' + account);
}
function rateLimiter(req, res, next) {
  if (req.path.startsWith('/webhooks/') || getSetting('anti_bot_enabled') !== '1') return next();
  const ip = clientIp(req);
  const limit = Number(getSetting('anti_bot_rpm') || 90);
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b || now > b.reset) { b = { count: 0, reset: now + 60000 }; buckets.set(ip, b); }
  b.count++;
  if (buckets.size > 20000) {
    for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
  }
  if (b.count > limit) {
    log('warn', 'antispam', 'Rate limit exceeded', { path: req.path }, ip);
    res.status(429).type('html').send('<h1>429 Too Many Requests</h1><p>Please slow down and try again later.</p>');
    return;
  }
  next();
}
const botPattern = /(python-requests|scrapy|spider|crawler|wget|libwww|httpie|ahrefs|semrush|mj12|dotbot)/i;
function botFilter(req, res, next) {
  const ua = req.headers['user-agent'] || '';
  if (getSetting('anti_bot_enabled') === '1' && botPattern.test(ua)) {
    log('warn', 'antispam', 'Suspicious user-agent blocked', { ua: ua.slice(0, 120) }, clientIp(req));
    return res.status(403).type('html').send('<h1>403 Forbidden</h1><p>Automated access is not allowed.</p>');
  }
  next();
}
function originCheck(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (req.path.startsWith('/webhooks/')) return next();
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
    return res.status(403).send('Invalid request origin');
  }
  const origin = req.headers.origin;
  if (origin) {
    try {
      const host = new URL(origin).host;
      if (host !== req.headers.host) return res.status(403).send('Invalid origin');
    } catch { return res.status(403).send('Invalid origin'); }
  }
  next();
}
function honeypot(req, res, next) {
  if (req.method === 'POST' && req.body && req.body.website) {
    log('warn', 'antispam', 'Honeypot triggered', { path: req.path }, clientIp(req));
    return res.status(400).send('Invalid submission');
  }
  next();
}
function clientIp(req) {
  const remote = req.socket.remoteAddress || '';
  // Trust X-Real-IP / X-Forwarded-For only when the request arrives through
  // a local reverse proxy (nginx on 127.0.0.1) or when TRUST_PROXY=1 forces it.
  // Direct remote clients cannot spoof these headers because we only honour
  // them for loopback connections.
  const fromLocalProxy = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(remote);
  if (process.env.TRUST_PROXY === '1' || fromLocalProxy) {
    const realIp = String(req.headers['x-real-ip'] || '').trim();
    if (realIp) return realIp;
    const forwarded = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return remote;
}
function countryFromRequest(req) {
  return req.headers['cf-ipcountry'] || req.headers['x-country-code'] || req.headers['x-geo-country'] || '';
}
function deviceInfo(req) {
  const ua = req.headers['user-agent'] || '';
  const mobile = /mobile|iphone|ipad|android/i.test(ua);
  let browser = 'Other';
  if (/edg\//i.test(ua)) browser = 'Edge';
  else if (/chrome\//i.test(ua)) browser = 'Chrome';
  else if (/safari\//i.test(ua)) browser = 'Safari';
  else if (/firefox\//i.test(ua)) browser = 'Firefox';
  let os = 'Unknown';
  if (/windows/i.test(ua)) os = 'Windows';
  else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/mac os x/i.test(ua)) os = 'macOS';
  else if (/linux/i.test(ua)) os = 'Linux';
  return `${browser} on ${os}${mobile ? ' (mobile)' : ''}`;
}
async function clientGeo(req) {
  const ip = clientIp(req);
  const headersCountry = countryFromRequest(req);
  if (!ip || /^(127\.|::1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) {
    return { ip, country: headersCountry || 'Local / unknown' };
  }
  try {
    const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,regionName,city`, { signal: AbortSignal.timeout(2500) });
    const data = await res.json();
    if (data.status === 'success') return { ip, country: [data.city, data.regionName, data.country].filter(Boolean).join(', ') };
  } catch {}
  return { ip, country: headersCountry || 'Unknown' };
}
function requireUser(req, res, next) {
  if (!req.user) { setFlash(res, 'error', req.t('sign_in_required')); return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl)); }
  next();
}
function requireAdmin(req, res, next) {
  if (!req.admin) return res.redirect('/admin/login');
  next();
}
function asyncRoute(fn) { return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next); }
function parseJson(value, fallback) { try { return JSON.parse(value); } catch { return fallback; } }
function randomOrderNo() {
  return 'NS-' + new Date().toISOString().slice(0, 10).replaceAll('-', '') + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
}
function randomRmaNo() { return 'RMA-' + crypto.randomBytes(4).toString('hex').toUpperCase(); }
function safeRedirect(path, fallback = '/') {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : fallback;
}
function utcNow() { return new Date().toISOString(); }
function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

module.exports = {
  parseCookies, signCookie, unsignCookie, setCookie, clearCookie, createSession, destroySession,
  sessionMiddleware, rateLimiter, botFilter, originCheck, honeypot, clientIp,
  requireUser, requireAdmin, asyncRoute, parseJson, randomOrderNo, randomRmaNo, safeRedirect, utcNow,
  setFlash, escapeHtml, clientGeo, deviceInfo, countryFromRequest, USER_COOKIE, ADMIN_COOKIE, LANG_COOKIE,
  loginAllowed, recordLoginFailure, clearLoginFailures,
  SHOP_TIMEZONE, amsterdamTime, amsterdamToUtc, amsterdamToday
};
