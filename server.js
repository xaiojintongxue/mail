'use strict';
process.env.NODE_NO_WARNINGS = process.env.NODE_NO_WARNINGS || '1';
const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { db, getSetting, log, touchStat, trackVisitor } = require('./src/db');
const { sessionMiddleware, rateLimiter, botFilter, originCheck, honeypot, clientIp, countryFromRequest, deviceInfo } = require('./src/util');
const { handleStripeWebhook, handleWorldfirstWebhook, handleWaffopancakeWebhook, handleThirdPartyWebhook } = require('./src/payments');

// ── Process-level resilience: never let an uncaught error take the site down ──
// Log the failure and keep serving. A fatal, unrecoverable signal (e.g. the
// event loop is broken) still escalates to prevent an inconsistent zombie state.
process.on('uncaughtException', (err) => {
  try {
    log('error', 'server', 'Uncaught exception: ' + (err?.message || err), { stack: err?.stack?.slice(0, 1500) }, '', 'system', 0);
  } catch { /* logging itself failed; still keep the process alive */ }
  console.error('[uncaughtException]', err?.message || err);
  // Do not exit: the HTTP server keeps running for unrelated requests.
});
process.on('unhandledRejection', (reason) => {
  try {
    log('error', 'server', 'Unhandled rejection: ' + (reason?.message || reason), { stack: reason?.stack?.slice(0, 1500) }, '', 'system', 0);
  } catch {}
  console.error('[unhandledRejection]', reason?.message || reason);
});

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

app.disable('x-powered-by');
// Behind a TLS-terminating reverse proxy (Nginx/Caddy) the app sees plain HTTP
// from 127.0.0.1, so req.protocol would be "http" and req.ip the proxy address.
// "loopback" only honours X-Forwarded-Proto / X-Forwarded-For when the request
// actually arrived from this machine, so it can stay enabled permanently: a
// client hitting the port directly is not loopback and its headers are ignored.
// Override with TRUST_PROXY=1 (trust any first hop, e.g. proxy in Docker),
// TRUST_PROXY=0 (never trust), or a subnet/CIDR list.
const trustProxyEnv = process.env.TRUST_PROXY;
if (trustProxyEnv === '0') {
  app.set('trust proxy', false);
} else if (trustProxyEnv) {
  app.set('trust proxy', trustProxyEnv === '1' ? 1 : trustProxyEnv);
} else {
  app.set('trust proxy', 'loopback');
}
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('etag', true);
if (process.env.NODE_ENV === 'production') app.enable('view cache');

// ── Gzip compression for text-like responses (mature, dependency-free) ──
const COMPRESSIBLE = /json|javascript|text\/|xml|svg|font|css|manifest/;
app.use((req, res, next) => {
  const accept = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/.test(accept) || req.method === 'HEAD') return next();
  const _write = res.write.bind(res);
  const _end = res.end.bind(res);
  let gz = null;
  const contentType = () => String(res.getHeader('Content-Type') || '');
  const shouldCompress = () => !res.getHeader('Content-Encoding') && COMPRESSIBLE.test(contentType());
  res.write = (chunk, encoding, cb) => {
    if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
    if (gz) { gz.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || '', encoding)); return true; }
    if (shouldCompress()) {
      gz = zlib.createGzip({ level: 6 });
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      gz.on('data', (d) => _write(d));
      gz.on('end', () => _end());
      gz.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || '', encoding));
      return true;
    }
    return _write(chunk, encoding, cb);
  };
  res.end = (chunk, encoding, cb) => {
    if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
    if (gz) {
      if (chunk) gz.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || '', encoding));
      gz.end();
      return res;
    }
    if (chunk && shouldCompress() && Buffer.byteLength(chunk) > 1024) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      return zlib.gzip(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding), { level: 6 }, (err, out) => _end(err ? chunk : out, cb));
    }
    return _end(chunk, encoding, cb);
  };
  next();
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  // Cache-busting version for static assets (based on CSS/JS mtime).
  if (res.locals.assetVersion === undefined) {
    try {
      const cssStat = fs.statSync(path.join(__dirname, 'public', 'css', 'site.css'));
      res.locals.assetVersion = Math.floor(cssStat.mtimeMs / 1000).toString(36);
    } catch { res.locals.assetVersion = '1'; }
  }
  next();
});
app.use(botFilter);
app.use(rateLimiter);

app.post('/webhooks/stripe', express.raw({ type: 'application/json', limit: '2mb' }), (req, res) => {
  try {
    const result = handleStripeWebhook(req.body.toString('utf8'), req.headers['stripe-signature']);
    res.json(result);
  } catch (err) {
    log('error', 'webhook', 'Stripe webhook error: ' + err.message, {}, clientIp(req));
    res.status(400).json({ error: err.message });
  }
});

// WorldFirst (万里汇) webhook — signature and amount verified in the handler
app.post('/webhooks/worldfirst', express.urlencoded({ extended: true, limit: '1mb' }), (req, res) => {
  try {
    res.json(handleWorldfirstWebhook(req.body || {}));
  } catch (err) {
    log('error', 'webhook', 'WorldFirst webhook error: ' + err.message, {}, clientIp(req));
    res.status(400).json({ error: 'Webhook rejected' });
  }
});

// WaffoPancake webhook — signature and amount verified in the handler
app.post('/webhooks/waffopancake', express.urlencoded({ extended: true, limit: '1mb' }), (req, res) => {
  try {
    res.json(handleWaffopancakeWebhook(req.body || {}));
  } catch (err) {
    log('error', 'webhook', 'WaffoPancake webhook error: ' + err.message, {}, clientIp(req));
    res.status(400).json({ error: 'Webhook rejected' });
  }
});

// Third-party cashier webhook (Alipay / WeChat Pay / Card) — signature verified
app.post('/webhooks/thirdparty', express.urlencoded({ extended: true, limit: '1mb' }), (req, res) => {
  try {
    res.json(handleThirdPartyWebhook(req.body || {}));
  } catch (err) {
    log('error', 'webhook', 'Third-party webhook error: ' + err.message, {}, clientIp(req));
    res.status(400).json({ error: 'Webhook rejected' });
  }
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(originCheck);
app.use(honeypot);
app.use(sessionMiddleware);

app.use((req, res, next) => {
  // Maintenance mode shows the upgrade page to storefront visitors only. It
  // must NOT block API endpoints or payment webhooks: a 503 to a provider
  // callback would desynchronise orders, and a 503 HTML body to /api/* would
  // break the front-end JS. Static assets stay live so the page still renders.
  // Enabled from the admin panel (Settings → Maintenance mode) for a clear,
  // one-click toggle; the MAINTENANCE=1 env var remains as a hard fallback for
  // when the database itself is being maintained and settings can't be read.
  const isMaintenance = getSetting('maintenance_mode') === '1' || process.env.MAINTENANCE === '1';
  const exempt = ['/admin', '/api/', '/webhooks/', '/css', '/js', '/uploads', '/assets', '/favicon'].some(p => req.path.startsWith(p));
  if (isMaintenance && !exempt) {
    res.setHeader('Retry-After', '3600');
    return res.status(503).render('upgrade', { pageTitle: req.t('upgrade_title'), pageDescription: req.t('upgrade_desc') });
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: '1d',
  setHeaders(res, filePath) {
    // Long cache for versioned assets and uploads; CSS/JS are versioned via query.
    const norm = filePath.replace(/\\/g, '/');
    if (norm.includes('uploads') || norm.includes('/css/') || norm.includes('/js/')) {
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    }
  }
}));

app.use((req, res, next) => {
  if (/text\/html/.test(res.getHeader('Content-Type') || '')) res.setHeader('Cache-Control', 'private, no-cache');
  if (req.path.startsWith('/admin')) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method === 'GET' && !req.path.startsWith('/admin') && !req.path.startsWith('/assets') && !req.path.startsWith('/uploads')) {
    try { trackVisitor(clientIp(req), req.user ? req.user.id : 0, countryFromRequest(req), deviceInfo(req)); } catch {}
  }
  next();
});

app.use('/', require('./src/routes/store'));
app.use('/', require('./src/routes/auth'));
app.use('/', require('./src/routes/account'));
app.use('/admin', require('./src/routes/admin'));

app.get('/robots.txt', (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  res.type('text/plain').send(`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /cart\nDisallow: /checkout\nDisallow: /account\nDisallow: /api/\nDisallow: /login\nDisallow: /register\nSitemap: ${base}/sitemap.xml\n`);
});
app.get('/sitemap.xml', (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  // XML requires &, <, >, " to be escaped; category URLs contain '?' and '&'.
  const xmlEscape = (s) => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
  const products = db.prepare("SELECT slug,updated_at FROM products WHERE status='active'").all();
  const cats = db.prepare("SELECT slug FROM categories WHERE active=1").all();
  const urls = ['/', '/shop'].concat(products.map(p => '/product/' + p.slug), cats.map(c => '/shop?category=' + c.slug));
  const siteLangs = ['en', 'zh', 'nl', 'de', 'fr'];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n` +
    urls.map(u => {
      const loc = xmlEscape(base + u);
      const sep = u.includes('?') ? '&amp;' : '?';
      const alts = siteLangs.map(l => `    <xhtml:link rel="alternate" hreflang="${l}" href="${loc}${sep}lang=${l}"/>\n`).join('');
      return `  <url>\n    <loc>${loc}</loc>\n${alts}    <changefreq>weekly</changefreq>\n  </url>\n`;
    }).join('') + '</urlset>';
  // Always revalidate: browsers must not reuse a cached (broken) sitemap.
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.type('application/xml').send(xml);
});

// Human-friendly sitemap page (plain HTML, no XSLT). The footer links here
// instead of the raw XML, so visitors never see the browser's XML view.
app.get('/sitemap', (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  const products = db.prepare("SELECT slug FROM products WHERE status='active' ORDER BY id DESC").all();
  const cats = db.prepare("SELECT slug,name_en FROM categories WHERE active=1 ORDER BY sort_order").all();
  const siteLangs = ['en', 'zh', 'nl', 'de', 'fr'];
  const langNames = { en: 'English', zh: '中文', nl: 'Nederlands', de: 'Deutsch', fr: 'Français' };
  res.render('sitemap', {
    pageTitle: req.t('sitemap'),
    pageDescription: req.t('sitemap'),
    base, products, cats, siteLangs, langNames
  });
});

app.use((req, res) => {
  res.status(404).render('404', { pageTitle: req.t('page_not_found') });
});
app.use((err, req, res, next) => {
  // Handle multer upload errors (including fileFilter rejections) gracefully.
  const isUploadErr = err && (err.name === 'MulterError' || /only image/i.test(err.message || ''));
  if (isUploadErr) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 20 MB)' :
      err.code === 'LIMIT_FILE_COUNT' ? 'Too many files (max 10)' :
      err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Unexpected file field' :
      /only image/i.test(err.message || '') ? 'Only image files are allowed (JPG/PNG/WEBP/GIF/SVG)' : err.message;
    log('warn', 'upload', 'Upload error: ' + (err.code || err.message), { path: req.path, code: err.code }, clientIp(req));
    if (req.path.startsWith('/admin')) {
      res.setHeader('Set-Cookie', 'ns_flash=' + Buffer.from(JSON.stringify({ error: msg })).toString('base64url') + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=60');
      return res.redirect(req.headers.referer || '/admin/products');
    }
    return res.status(400).json({ error: msg });
  }
  log('error', 'server', err.message, { stack: err.stack?.slice(0, 1000), path: req.path }, clientIp(req));
  if (res.headersSent) return next(err);
  // Never leak internal error details to visitors; details stay in admin logs.
  if (req.path.startsWith('/api/') || req.path.startsWith('/webhooks/')) {
    return res.status(500).json({ error: process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message });
  }
  res.status(500).render('error', { pageTitle: req.t('error'), message: '' });
});

function cleanup() {
  const period = getSetting('inactivity_period') || '1y';
  // 'never' keeps accounts indefinitely; only expired sessions are still pruned.
  if (period !== 'never') {
    const months = { '6m': 6, '1y': 12, '2y': 24, '3y': 36 }[period] || 12;
    const cutoff = new Date(Date.now() - months * 30 * 86400000).toISOString();
    const stale = db.prepare("SELECT id,email FROM users WHERE COALESCE(last_login_at,created_at) < ?").all(cutoff);
    for (const u of stale) {
      db.prepare('DELETE FROM users WHERE id=?').run(u.id);
      db.prepare('DELETE FROM sessions WHERE kind=? AND ref_id=?').run('user', u.id);
      log('info', 'retention', 'Inactive user removed', { user_id: u.id, email: u.email }, '', 'system', 0);
    }
  }
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Math.floor(Date.now() / 1000));
  // Cancel abandoned checkouts so reserved stock is released. Timeout matches
  // the payment session lifetime (Stripe Checkout = 24h); configurable.
  const pendingHours = Math.max(1, Math.min(168, Number(getSetting('pending_order_timeout_hours')) || 24));
  const cancelled = require('./src/orders').cancelExpiredPendingOrders(pendingHours);
  if (cancelled > 0) log('info', 'order', 'Expired pending orders cancelled', { count: cancelled, timeout_hours: pendingHours }, '', 'system', 0);
  // Bound activity-log growth: keep ~1 year and cap the total size (~100 MB).
  require('./src/db').pruneLogs();
}
cleanup();
setInterval(cleanup, 24 * 3600 * 1000).unref();

// ── Health monitor with email alerting ──
require('./src/monitor').start();

const server = app.listen(PORT, HOST, () => {
  console.log(`ArvinCommerce running at http://localhost:${PORT}`);
  log('info', 'server', `Server started on port ${PORT}`, { node: process.version });
  if (getSetting('maintenance_mode') === '1' || process.env.MAINTENANCE === '1') {
    // Loud, searchable marker so a forgotten maintenance toggle is easy to spot.
    log('warn', 'server', 'MAINTENANCE MODE IS ON — storefront is showing the upgrade page', {}, '', 'system', 0);
    console.log('[maintenance] MAINTENANCE MODE IS ON — storefront shows the upgrade page.');
  }
});
module.exports = { app, server };
