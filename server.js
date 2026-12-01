'use strict';
process.env.NODE_NO_WARNINGS = process.env.NODE_NO_WARNINGS || '1';
const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { db, getSetting, log, touchStat, trackVisitor } = require('./src/db');
const { sessionMiddleware, rateLimiter, botFilter, originCheck, honeypot, clientIp, countryFromRequest, deviceInfo } = require('./src/util');
const { handleStripeWebhook, markPaid } = require('./src/payments');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('etag', true);
if (process.env.NODE_ENV === 'production') app.enable('view cache');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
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

// WorldFirst (万里汇) webhook
app.post('/webhooks/worldfirst', express.urlencoded({ extended: true, limit: '1mb' }), (req, res) => {
  try {
    const orderNo = req.body.order_no || req.body.out_trade_no || '';
    const status = req.body.status || req.body.trade_status || '';
    if (orderNo && ['paid', 'success', 'TRADE_SUCCESS'].includes(status)) {
      markPaid(orderNo, 'worldfirst', req.body.trade_no || req.body.transaction_id || '', req.body);
    }
    res.json({ received: true });
  } catch (err) {
    log('error', 'webhook', 'WorldFirst webhook error: ' + err.message, {}, clientIp(req));
    res.status(400).json({ error: err.message });
  }
});

// WaffoPancake webhook
app.post('/webhooks/waffopancake', express.urlencoded({ extended: true, limit: '1mb' }), (req, res) => {
  try {
    const orderNo = req.body.order || req.body.order_no || '';
    const status = req.body.status || req.body.payment_status || '';
    if (orderNo && ['paid', 'success', 'completed'].includes(status)) {
      markPaid(orderNo, 'waffopancake', req.body.transaction || req.body.txn_id || '', req.body);
    }
    res.json({ received: true });
  } catch (err) {
    log('error', 'webhook', 'WaffoPancake webhook error: ' + err.message, {}, clientIp(req));
    res.status(400).json({ error: err.message });
  }
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(originCheck);
app.use(honeypot);
app.use(sessionMiddleware);

app.use((req, res, next) => {
  if (process.env.MAINTENANCE === '1' && !req.path.startsWith('/admin') && !req.path.startsWith('/css') && !req.path.startsWith('/js') && !req.path.startsWith('/uploads')) {
    return res.status(503).render('upgrade', { pageTitle: req.t('upgrade_title'), pageDescription: req.t('upgrade_desc') });
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: '1h',
  setHeaders(res, filePath) {
    if (filePath.includes('uploads')) res.setHeader('Cache-Control', 'public, max-age=604800');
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
  const products = db.prepare("SELECT slug,updated_at FROM products WHERE status='active'").all();
  const cats = db.prepare("SELECT slug FROM categories WHERE active=1").all();
  const urls = ['/', '/shop'].concat(products.map(p => '/product/' + p.slug), cats.map(c => '/shop?category=' + c.slug));
  const xml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">` +
    urls.map(u => {
      const loc = base + u;
      const sep = u.includes('?') ? '&' : '?';
      return `<url><loc>${loc}</loc><xhtml:link rel="alternate" hreflang="en" href="${loc}${sep}lang=en"/><xhtml:link rel="alternate" hreflang="zh" href="${loc}${sep}lang=zh"/><changefreq>weekly</changefreq></url>`;
    }).join('') + '</urlset>';
  res.type('application/xml').send(xml);
});

app.use((req, res) => {
  res.status(404).render('404', { pageTitle: req.t('page_not_found') });
});
app.use((err, req, res, next) => {
  // Handle multer upload errors gracefully
  if (err && err.name === 'MulterError') {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 20 MB)' :
      err.code === 'LIMIT_FILE_COUNT' ? 'Too many files (max 10)' :
      err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Unexpected file field' : err.message;
    log('warn', 'upload', 'Multer error: ' + err.code, { path: req.path, code: err.code }, clientIp(req));
    if (req.path.startsWith('/admin')) {
      res.setHeader('Set-Cookie', 'ns_flash=' + Buffer.from(JSON.stringify({ error: msg })).toString('base64url') + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=60');
      return res.redirect(req.headers.referer || '/admin/products');
    }
    return res.status(400).json({ error: msg });
  }
  log('error', 'server', err.message, { stack: err.stack?.slice(0, 1000), path: req.path }, clientIp(req));
  if (res.headersSent) return next(err);
  if (req.path.startsWith('/api/') || req.path.startsWith('/webhooks/')) return res.status(500).json({ error: err.message });
  res.status(500).render('upgrade', { pageTitle: req.t('upgrade_title'), pageDescription: req.t('upgrade_desc') });
});

function cleanup() {
  const period = getSetting('inactivity_period') || '1y';
  const months = { '6m': 6, '1y': 12, '2y': 24, '3y': 36 }[period] || 12;
  const cutoff = new Date(Date.now() - months * 30 * 86400000).toISOString();
  const stale = db.prepare("SELECT id,email FROM users WHERE COALESCE(last_login_at,created_at) < ?").all(cutoff);
  for (const u of stale) {
    db.prepare('DELETE FROM users WHERE id=?').run(u.id);
    db.prepare('DELETE FROM sessions WHERE kind=? AND ref_id=?').run('user', u.id);
    log('info', 'retention', 'Inactive user removed', { user_id: u.id, email: u.email }, '', 'system', 0);
  }
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Math.floor(Date.now() / 1000));
}
cleanup();
setInterval(cleanup, 24 * 3600 * 1000).unref();

const server = app.listen(PORT, HOST, () => {
  console.log(`Northstar Commerce running at http://localhost:${PORT}`);
  log('info', 'server', `Server started on port ${PORT}`, { node: process.version });
});
module.exports = { app, server };
