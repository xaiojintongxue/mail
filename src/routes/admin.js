'use strict';
const express = require('express');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const { db, DATA_DIR, UPLOAD_DIR, getSetting, setSetting, getAllSettings, hashPassword, verifyPassword, log } = require('../db');
const { requireAdmin, setFlash, clientIp, utcNow, parseJson, asyncRoute, loginAllowed, recordLoginFailure, clearLoginFailures, amsterdamToUtc, amsterdamTime } = require('../util');
const { CARRIERS, carrierById, addTrackingEvent } = require('../shipping');
const { refundPayment } = require('../payments');
const { transaction, reserveStock, releaseStock, updateOrderAfterRefund } = require('../orders');
const { translateText } = require('../translate');
const { sendShippingNotice } = require('../mail');
const { translateAdminHtml } = require('../admin-i18n');

const router = express.Router();
const CURRENCIES = [
  ['EUR', 'Euro (€)'], ['USD', 'US Dollar ($)'], ['GBP', 'British Pound (£)'], ['CNY', 'Chinese Yuan (¥)'],
  ['JPY', 'Japanese Yen (¥)'], ['CAD', 'Canadian Dollar (C$)'], ['AUD', 'Australian Dollar (A$)'],
  ['CHF', 'Swiss Franc (CHF)'], ['SEK', 'Swedish Krona (kr)'], ['NOK', 'Norwegian Krone (kr)'],
  ['DKK', 'Danish Krone (kr)'], ['PLN', 'Polish Złoty (zł)'], ['HKD', 'Hong Kong Dollar (HK$)'], ['SGD', 'Singapore Dollar (S$)']
];
const PERMISSIONS = [
  ['products', 'Products & stock'], ['orders', 'Orders & shipping'], ['returns', 'Returns'],
  ['customers', 'Customers'], ['content', 'Announcements & reviews'], ['analytics', 'Analytics'],
  ['logs', 'Logs'], ['system', 'System & backup'], ['settings', 'Settings']
];
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
fs.mkdirSync(BACKUP_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg' }[file.mimetype] || '';
    cb(null, 'img-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + ext);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif|svg\+xml)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  }
});

// Wrap multer so upload errors (too large / too many / wrong type) surface as a
// clear, actionable flash message instead of a generic 500 page.
function uploadImages(field, maxCount) {
  return (req, res, next) => {
    upload.array(field, maxCount)(req, res, (err) => {
      if (!err) return next();
      let msg;
      if (err.code === 'LIMIT_FILE_SIZE') msg = '图片过大：单张图片不能超过 20MB，请压缩后重新上传（Image exceeds 20 MB — please compress it）。';
      else if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') msg = `图片过多：一次最多上传 ${maxCount} 张图片（Maximum ${maxCount} images per upload）。`;
      else msg = '只能上传图片文件（JPG / PNG / WEBP / GIF / SVG）。Only image files are allowed.';
      setFlash(res, 'error', msg);
      log('warn', 'product', 'Image upload rejected: ' + (err.code || err.message), {}, clientIp(req), 'admin', req.admin?.id || 0);
      const id = req.params.id;
      return res.redirect(id ? '/admin/product/' + id + '/edit' : '/admin/product/new');
    });
  };
}

// Validate product form fields, returning false (with a clear flash message)
// so the operator knows exactly what to fix.
function validateProductFields(req, res) {
  if (!String(req.body.name_en || '').trim()) {
    setFlash(res, 'error', '英文名称必填（作为回退语言）。English name is required.');
    return false;
  }
  const price = Number(req.body.price);
  if (req.body.price !== '' && req.body.price != null && (!Number.isFinite(price) || price < 0)) {
    setFlash(res, 'error', '价格输入无效，请输入大于等于 0 的数字（Invalid price — enter a number ≥ 0）。');
    return false;
  }
  const stock = Number(req.body.stock);
  if (req.body.stock !== '' && req.body.stock != null && (!Number.isFinite(stock) || stock < 0 || !Number.isInteger(stock))) {
    setFlash(res, 'error', '库存输入无效，请输入大于等于 0 的整数（Invalid stock — enter a whole number ≥ 0）。');
    return false;
  }
  return true;
}

router.use((req, res, next) => {
  if (req.lang === 'zh') {
    const originalRender = res.render.bind(res);
    res.render = function (view, options, done) {
      if (typeof options === 'function') { done = options; options = {}; }
      originalRender(view, options || {}, (err, html) => {
        if (err) {
          log('error', 'server', 'Admin render failed: ' + err.message, { stack: err.stack?.slice(0, 500) }, clientIp(req), 'admin', req.admin?.id || 0);
          return done ? done(err) : res.status(500).send('Internal error');
        }
        const translated = translateAdminHtml(html);
        if (done) return done(null, translated);
        res.send(translated);
      });
    };
  }
  next();
});

router.get('/login', (req, res) => {
  if (req.admin) return res.redirect('/admin');
  res.render('admin/login', { pageTitle: 'Admin sign in', layout: 'admin/layout' });
});
router.post('/login', (req, res) => {
  const username = String(req.body.username || '').trim();
  const ip = clientIp(req);
  if (!loginAllowed(ip, username)) {
    log('warn', 'auth', 'Admin login blocked (too many attempts)', { username }, ip);
    setFlash(res, 'error', 'Invalid username or password');
    return res.redirect('/admin/login');
  }
  const admin = db.prepare('SELECT * FROM admins WHERE username=?').get(username);
  if (!admin || !admin.active || !verifyPassword(String(req.body.password || ''), admin.password_hash)) {
    recordLoginFailure(ip, username);
    log('warn', 'auth', 'Failed admin login', { username }, ip);
    setFlash(res, 'error', 'Invalid username or password');
    return res.redirect('/admin/login');
  }
  clearLoginFailures(ip, username);
  const { createSession } = require('../util');
  createSession(res, 'admin', admin.id);
  db.prepare('UPDATE admins SET last_login_at=? WHERE id=?').run(utcNow(), admin.id);
  log('info', 'auth', 'Admin signed in', { username }, clientIp(req), 'admin', admin.id);
  res.redirect('/admin');
});
router.get('/logout', (req, res) => {
  if (req.admin) log('info', 'auth', 'Admin signed out', {}, clientIp(req), 'admin', req.admin.id);
  require('../util').destroySession(req, res);
  res.redirect('/admin/login');
});

router.use(requireAdmin);
function adminCan(req, key) {
  if (req.admin.role === 'superadmin') return true;
  const perms = parseJson(req.admin.permissions_json, []);
  return Array.isArray(perms) && perms.includes(key);
}
router.use((req, res, next) => {
  res.locals.adminLayout = true;
  res.locals.adminSection = req.path.split('/')[2] || '';
  res.locals.settings = getAllSettings();
  res.locals.carriers = CARRIERS;
  res.locals.currencies = CURRENCIES;
  res.locals.permissions = PERMISSIONS;
  res.locals.carrierById = carrierById;
  res.locals.statusLabel = statusLabel;
  res.locals.adminCan = (key) => adminCan(req, key);
  next();
});
router.use((req, res, next) => {
  const p = req.path;
  let key = null;
  if (p.startsWith('/products') || p.startsWith('/product') || p.startsWith('/categories') || p.startsWith('/api/translate')) key = 'products';
  else if (p.startsWith('/orders') || p.startsWith('/order') || p.startsWith('/reconciliation')) key = 'orders';
  else if (p.startsWith('/returns') || p.startsWith('/return')) key = 'returns';
  else if (p.startsWith('/users') || p.startsWith('/user/') || p.startsWith('/support')) key = 'customers';
  else if (p.startsWith('/admins')) {
    // Admin account management is restricted to superadmins; it must never
    // fall through the permission map unchecked.
    if (req.admin.role !== 'superadmin') return res.status(403).render('admin/forbidden', { pageTitle: 'Access denied' });
    return next();
  }
  else if (p.startsWith('/announcements') || p.startsWith('/reviews')) key = 'content';
  else if (p.startsWith('/analytics')) key = 'analytics';
  else if (p.startsWith('/logs')) key = 'logs';
  else if (p.startsWith('/system') || p.startsWith('/backup')) key = 'system';
  else if (p.startsWith('/settings')) key = 'settings';
  if (key && !adminCan(req, key)) return res.status(403).render('admin/forbidden', { pageTitle: 'Access denied' });
  next();
});

async function fillTranslations(body, fieldBases = ['name', 'desc']) {
  for (const base of fieldBases) {
    for (const [src, dst, from, to] of [[`${base}_en`, `${base}_zh`, 'en', 'zh'], [`${base}_zh`, `${base}_en`, 'zh', 'en']]) {
      if (!String(body[dst] || '').trim() && String(body[src] || '').trim()) {
        body[dst] = await translateText(body[src], from, to);
      }
    }
  }
}
function toUtcIso(localDatetime) {
  // Admin-entered datetimes (flash sale / announcement schedule) are in the
  // shop timezone (Amsterdam); convert to UTC for storage.
  return amsterdamToUtc(localDatetime);
}
function adminLog(req, category, message, meta = {}) {
  log('info', category, message, meta, clientIp(req), 'admin', req.admin.id);
}
function statusLabel(status, lang) {
  const map = {
    pending: ['Pending', '待处理'], paid: ['Paid', '已支付'], processing: ['Processing', '处理中'],
    shipped: ['Shipped', '已发货'], completed: ['Completed', '已完成'], cancelled: ['Cancelled', '已取消'],
    refunded: ['Refunded', '已退款'], approved: ['Approved', '已批准'], rejected: ['Rejected', '已拒绝'],
    received: ['Received', '已收货'], closed: ['Closed', '已关闭'], visible: ['Visible', '显示'], hidden: ['Hidden', '隐藏']
  };
  const e = map[status] || [status, status];
  return lang === 'zh' ? e[1] : e[0];
}

function cpuSample() {
  const cpus = os.cpus();
  const total = cpus.reduce((a, c) => {
    const t = Object.values(c.times).reduce((x, y) => x + y, 0);
    return { idle: a.idle + c.times.idle, total: a.total + t };
  }, { idle: 0, total: 0 });
  return total;
}
let lastCpu = cpuSample();

// ── Linux /proc readers (no manual server config needed) ──
function readProc(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } }
// Real available memory on Linux includes reclaimable cache (MemAvailable),
// which os.freemem() (MemFree) does not — using it avoids a falsely high usage.
function linuxMemory() {
  const txt = readProc('/proc/meminfo');
  const pick = k => { const m = new RegExp('^' + k + ':\\s+(\\d+)', 'm').exec(txt); return m ? Number(m[1]) * 1024 : 0; };
  return { total: pick('MemTotal'), available: pick('MemAvailable') };
}
function linuxCpuSample() {
  const m = /^cpu\s+([\d\s]+)/m.exec(readProc('/proc/stat'));
  if (!m) return null;
  const p = m[1].trim().split(/\s+/).map(Number);
  const idle = (p[3] || 0) + (p[4] || 0); // idle + iowait
  return { idle, total: p.reduce((a, b) => a + b, 0) };
}
function linuxDistro() {
  const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(readProc('/etc/os-release'));
  return m ? m[1].trim() : '';
}
function linuxUptimeSeconds() {
  const m = /^([\d.]+)/.exec(readProc('/proc/uptime'));
  return m ? Number(m[1]) : 0;
}

async function systemStatus() {
  const isLinux = os.platform() === 'linux';

  // CPU — prefer /proc/stat on Linux (stable deltas), fall back to os.cpus().
  let cpuPercent = 0;
  if (isLinux) {
    const a = linuxCpuSample();
    await new Promise(r => setTimeout(r, 200));
    const b = linuxCpuSample();
    if (a && b) {
      const td = (b.total - a.total) || 1;
      const id = b.idle - a.idle;
      cpuPercent = Math.max(0, Math.min(100, Math.round((1 - id / td) * 100)));
    }
  } else {
    const before = lastCpu;
    await new Promise(r => setTimeout(r, 120));
    const after = cpuSample();
    lastCpu = after;
    const totalDiff = after.total - before.total || 1;
    const idleDiff = after.idle - before.idle;
    cpuPercent = Math.max(0, Math.min(100, Math.round((1 - idleDiff / totalDiff) * 100)));
  }

  // Memory — MemAvailable on Linux, os.freemem() elsewhere.
  let memTotal = 0, memUsed = 0, memPercent = 0;
  if (isLinux) {
    const m = linuxMemory();
    if (m.total > 0) {
      memTotal = m.total;
      const avail = m.available > 0 ? m.available : os.freemem();
      memUsed = Math.max(0, memTotal - avail);
      memPercent = Math.round((memUsed / memTotal) * 100);
    }
  }
  if (!memTotal) {
    memTotal = os.totalmem();
    memUsed = memTotal - os.freemem();
    memPercent = Math.round((memUsed / memTotal) * 100);
  }

  // Disk — filesystem of the project directory (auto-detected).
  let fsInfo;
  try { fsInfo = fs.statfsSync(path.join(__dirname, '..', '..')); } catch { fsInfo = null; }
  const diskTotal = fsInfo ? fsInfo.blocks * fsInfo.bsize : 0;
  const diskFree = fsInfo ? fsInfo.bavail * fsInfo.bsize : 0;
  const diskPercent = fsInfo ? Math.round((1 - diskFree / diskTotal) * 100) : 0;

  const warnings = [];
  if (cpuPercent > 85) warnings.push({ level: 'danger', text: `CPU usage is ${cpuPercent}%. Reduce image processing/backup frequency, or upgrade the server vCPU (System → Server status).` });
  else if (cpuPercent > 70) warnings.push({ level: 'warn', text: `CPU usage is ${cpuPercent}%. Watch traffic spikes and consider a larger plan.` });
  if (memPercent > 90) warnings.push({ level: 'danger', text: `Memory usage is ${memPercent}%. Restart the app after saving a backup, or upgrade RAM (System → Server status).` });
  else if (memPercent > 80) warnings.push({ level: 'warn', text: `Memory usage is ${memPercent}%. Consider upgrading RAM if it stays high.` });
  if (diskFree < 2 * 1024 ** 3 || diskPercent > 92) warnings.push({ level: 'danger', text: `Disk space is low (${(diskFree / 1024 ** 3).toFixed(1)} GB free). Clean old backups in System → Backups or expand storage before the next backup.` });

  const machineUptime = isLinux ? linuxUptimeSeconds() : 0;
  return {
    cpuPercent, memPercent, memTotal, memUsed, diskPercent, diskTotal, diskFree,
    uptime: Math.round(process.uptime()), load: os.loadavg().map(n => n.toFixed(2)).join(' / '),
    node: process.version, platform: os.platform() + ' ' + os.arch(),
    hostname: os.hostname(), distro: isLinux ? linuxDistro() : '', machineUptime,
    warnings
  };
}
const ANALYTICS_RANGES = {
  '24h': 1, '3d': 3, '7d': 7, '30d': 30, '180d': 180, '365d': 365
};
function analytics(range) {
  range = ANALYTICS_RANGES[range] ? range : '7d';
  const days = ANALYTICS_RANGES[range];
  const now = new Date();
  const labels = [];
  let visits = [], orders = [], revenue = [], productViews = [], uv = [], gmv = [];
  let startDate, dayKeys = [];

  if (range === '24h') {
    const keys = [];
    for (let i = 23; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 3600000);
      const key = d.toISOString().slice(0, 13);
      keys.push(key);
      labels.push(String(d.getUTCHours()).padStart(2, '0') + ':00');
    }
    startDate = keys[0] + ':00:00.000Z';
    const visitRows = db.prepare('SELECT hour_key,visits FROM hourly_stats WHERE hour_key>=?').all(keys[0]);
    const pvRows = db.prepare('SELECT hour_key,SUM(views) n FROM product_hourly_stats WHERE hour_key>=? GROUP BY hour_key').all(keys[0]);
    const orderRows = db.prepare("SELECT substr(created_at,1,13) k,COUNT(*) n FROM orders WHERE created_at>=? GROUP BY k").all(startDate);
    const revRows = db.prepare("SELECT substr(paid_at,1,13) k,SUM(total_cents) n FROM orders WHERE paid_at>=? GROUP BY k").all(startDate);
    const gmvRows = db.prepare("SELECT substr(created_at,1,13) k,SUM(total_cents) n FROM orders WHERE created_at>=? GROUP BY k").all(startDate);
    const map = rows => Object.fromEntries(rows.map(r => [r.k, r.n]));
    const vm = map(visitRows), pm = map(pvRows), om = map(orderRows), rm = map(revRows), gm = map(gmvRows);
    const uvRows = db.prepare("SELECT substr(visited_at,1,13) k,COUNT(DISTINCT ip||':'||user_id) n FROM visitor_log WHERE visited_at>=? GROUP BY k").all(startDate);
    const um = map(uvRows);
    keys.forEach(k => {
      visits.push(vm[k] || 0); productViews.push(pm[k] || 0);
      orders.push(om[k] || 0); revenue.push(Math.round((rm[k] || 0) / 100));
      gmv.push(Math.round((gm[k] || 0) / 100)); uv.push(um[k] || 0);
    });
  } else {
    dayKeys = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
      dayKeys.push(d.toISOString().slice(0, 10));
    }
    startDate = dayKeys[0] + 'T00:00:00.000Z';
    const bucketKey = day => {
      if (days >= 180) return day.slice(0, 7);
      if (days >= 30) {
        const idx = dayKeys.indexOf(day);
        return dayKeys[Math.floor(idx / 7) * 7];
      }
      return day;
    };
    const buckets = [];
    dayKeys.forEach(day => {
      const k = bucketKey(day);
      if (!buckets.includes(k)) buckets.push(k);
    });
    buckets.forEach(k => labels.push(days >= 180 ? k : k.slice(5)));
    const index = Object.fromEntries(buckets.map((k, i) => [k, i]));
    const zero = () => buckets.map(() => 0);
    const v = zero(), pv = zero(), o = zero(), r = zero(), g = zero(), u = zero();
    db.prepare('SELECT stat_date,visits,product_views,orders,revenue_cents FROM daily_stats WHERE stat_date>=?').all(dayKeys[0])
      .forEach(row => {
        const i = index[bucketKey(row.stat_date)]; if (i === undefined) return;
        v[i] += row.visits; pv[i] += row.product_views; o[i] += row.orders; r[i] += row.revenue_cents;
      });
    db.prepare('SELECT substr(created_at,1,10) day,COUNT(*) n FROM orders WHERE created_at>=? GROUP BY day').all(startDate)
      .forEach(row => { const i = index[bucketKey(row.day)]; if (i !== undefined) o[i] += row.n; });
    db.prepare('SELECT substr(paid_at,1,10) day,SUM(total_cents) n FROM orders WHERE paid_at>=? GROUP BY day').all(startDate)
      .forEach(row => { const i = index[bucketKey(row.day)]; if (i !== undefined) r[i] += row.n; });
    db.prepare('SELECT substr(created_at,1,10) day,SUM(total_cents) n FROM orders WHERE created_at>=? GROUP BY day').all(startDate)
      .forEach(row => { const i = index[bucketKey(row.day)]; if (i !== undefined) g[i] += row.n; });
    db.prepare('SELECT stat_date,SUM(views) n FROM product_daily_stats WHERE stat_date>=? GROUP BY stat_date').all(dayKeys[0])
      .forEach(row => { const i = index[bucketKey(row.stat_date)]; if (i !== undefined) pv[i] += row.n; });
    db.prepare("SELECT substr(visited_at,1,10) day,COUNT(DISTINCT ip||':'||user_id) n FROM visitor_log WHERE visited_at>=? GROUP BY day").all(startDate)
      .forEach(row => { const i = index[bucketKey(row.day)]; if (i !== undefined) u[i] += row.n; });
    visits = v; productViews = pv; orders = o; revenue = r.map(n => Math.round(n / 100));
    gmv = g.map(n => Math.round(n / 100)); uv = u;
  }

  const catStart = range === '24h' ? startDate.slice(0, 10) : dayKeys[0];
  const hourStart = new Date(now.getTime() - 23 * 3600000).toISOString().slice(0, 13);

  // ── KPI metrics ──
  const totalOrders = orders.reduce((a, b) => a + b, 0);
  const totalGmvCents = db.prepare("SELECT COALESCE(SUM(total_cents),0) n FROM orders WHERE created_at>=?").get(startDate).n;
  const paidOrders = db.prepare("SELECT COUNT(*) n,COALESCE(SUM(total_cents),0) s FROM orders WHERE paid_at>=? AND status IN ('paid','processing','shipped','completed')").get(startDate);
  const refundRow = db.prepare("SELECT COALESCE(SUM(r.amount_cents),0) n,COUNT(*) c FROM refunds r WHERE r.created_at>=? AND r.status IN ('processing','refunded')").get(startDate);
  const newUsers = db.prepare('SELECT COUNT(*) n FROM users WHERE created_at>=?').get(startDate).n;
  const pendingShip = db.prepare("SELECT COUNT(*) n FROM orders WHERE status IN ('paid','processing')").get().n;
  const pendingAfter = db.prepare("SELECT COUNT(*) n FROM returns WHERE status='pending'").get().n;
  const totalReturns = db.prepare('SELECT COUNT(*) n FROM returns WHERE created_at>=?').get(startDate).n;
  const totalPaidOrders = paidOrders.n || 1;
  const netSalesCents = (paidOrders.s || 0) - (refundRow.n || 0);
  const aov = totalOrders ? Math.round(totalGmvCents / totalOrders) : 0;
  const conversionRate = totalOrders ? ((paidOrders.n / totalOrders) * 100).toFixed(1) : '0.0';
  const returnRate = totalOrders ? ((totalReturns / totalOrders) * 100).toFixed(1) : '0.0';
  const refundRate = paidOrders.s ? ((refundRow.n / paidOrders.s) * 100).toFixed(1) : '0.0';

  // ── Cart abandonment ──
  const cartAdds = db.prepare("SELECT COUNT(*) n FROM cart_events WHERE event_type='add' AND created_at>=?").get(startDate).n;
  const cartCheckouts = db.prepare("SELECT COUNT(*) n FROM cart_events WHERE event_type='checkout' AND created_at>=?").get(startDate).n;
  const cartAbandonRate = cartAdds ? (((cartAdds - cartCheckouts) / cartAdds) * 100).toFixed(1) : '0.0';

  // ── Hourly visit distribution (for 24h) ──
  const hourDist = [];
  if (range === '24h') {
    const rows = db.prepare('SELECT hour_key,visits FROM hourly_stats WHERE hour_key>=?').all(hourStart);
    for (let i = 0; i < 24; i++) {
      const d = new Date(now.getTime() - (23 - i) * 3600000);
      const key = d.toISOString().slice(0, 13);
      const row = rows.find(r => r.hour_key === key);
      hourDist.push({ hour: String(d.getUTCHours()).padStart(2, '0'), visits: row ? row.visits : 0 });
    }
  } else {
    const rows = db.prepare("SELECT substr(visited_at,12,2) h,COUNT(*) n FROM visitor_log WHERE visited_at>=? GROUP BY h").all(startDate);
    for (let i = 0; i < 24; i++) {
      const row = rows.find(r => r.h === String(i).padStart(2, '0'));
      hourDist.push({ hour: String(i).padStart(2, '0'), visits: row ? row.n : 0 });
    }
  }

  // ── Top 10 products (with views, orders, revenue, conversion) ──
  const topProducts = db.prepare(`
    SELECT p.id,p.name_en,p.name_zh,p.slug,p.stock,
      COALESCE(v.views,0) views,
      COALESCE(s.qty,0) qty,
      COALESCE(s.revenue,0) revenue
    FROM products p
    LEFT JOIN (SELECT product_id,SUM(views) views FROM product_daily_stats WHERE stat_date>=? GROUP BY product_id) v ON v.product_id=p.id
    LEFT JOIN (SELECT oi.product_id,SUM(oi.qty) qty,SUM(oi.price_cents*oi.qty) revenue
      FROM order_items oi JOIN orders o ON o.id=oi.order_id
      WHERE o.status IN ('paid','processing','shipped','completed') AND o.created_at>=?
      GROUP BY oi.product_id) s ON s.product_id=p.id
    ORDER BY qty DESC,views DESC LIMIT 10`).all(catStart, startDate);

  // ── Product views detail (which products users viewed) ──
  const productViewDetail = db.prepare(`
    SELECT p.id,p.name_en,p.name_zh,p.slug,SUM(d.views) views
    FROM product_daily_stats d JOIN products p ON p.id=d.product_id
    WHERE d.stat_date>=? GROUP BY p.id ORDER BY views DESC LIMIT 20`).all(catStart);

  // ── User geography (country from IP) ──
  const geoRows = db.prepare(`
    SELECT country,COUNT(DISTINCT ip||':'||user_id) visitors,COUNT(*) hits
    FROM visitor_log WHERE visited_at>=? AND country!=''
    GROUP BY country ORDER BY visitors DESC LIMIT 12`).all(startDate);

  // ── User devices ──
  const deviceRows = db.prepare(`
    SELECT device,COUNT(DISTINCT ip||':'||user_id) visitors,COUNT(*) hits
    FROM visitor_log WHERE visited_at>=? AND device!=''
    GROUP BY device ORDER BY visitors DESC LIMIT 10`).all(startDate);

  // ── Low stock warnings ──
  const lowStock = db.prepare("SELECT id,name_en,name_zh,slug,stock FROM products WHERE status='active' AND stock<=5 ORDER BY stock ASC LIMIT 15").all();

  return {
    labels, visits, orders, revenue, productViews, uv, gmv,
    productViewRows: productViewDetail.slice(0, 8),
    productViewDetail,
    topProducts, range, hourDist, geoRows, deviceRows, lowStock,
    kpi: {
      uv: uv.reduce((a, b) => a + b, 0),
      pv: visits.reduce((a, b) => a + b, 0),
      gmv: Math.round(totalGmvCents / 100),
      netSales: Math.round(netSalesCents / 100),
      orders: totalOrders,
      aov: Math.round(aov / 100),
      conversionRate,
      cartAbandonRate,
      newUsers,
      refundAmount: Math.round(refundRow.n / 100),
      refundRate,
      returnRate,
      pendingShip,
      pendingAfter,
      lowStockCount: lowStock.length
    },
    totals: {
      visits: visits.reduce((a, b) => a + b, 0),
      productViews: productViews.reduce((a, b) => a + b, 0),
      orders: totalOrders,
      revenue: revenue.reduce((a, b) => a + b, 0),
      uv: uv.reduce((a, b) => a + b, 0),
      gmv: Math.round(totalGmvCents / 100)
    }
  };
}

router.get('/', asyncRoute(async (req, res) => {
  const status = await systemStatus();
  const counts = {
    orders: db.prepare("SELECT COUNT(*) n FROM orders WHERE status IN ('pending','paid','processing')").get().n,
    products: db.prepare("SELECT COUNT(*) n FROM products WHERE status='active'").get().n,
    users: db.prepare('SELECT COUNT(*) n FROM users').get().n,
    returns: db.prepare("SELECT COUNT(*) n FROM returns WHERE status='pending'").get().n,
    revenue: db.prepare("SELECT COALESCE(SUM(total_cents),0) n FROM orders WHERE status IN ('paid','processing','shipped','completed')").get().n
  };
  const recentOrders = db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 6').all();
  const recentLogs = db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 8').all();
  res.render('admin/dashboard', { pageTitle: 'Dashboard', status, counts, recentOrders, recentLogs, analytics: analytics('day'), statusLabel });
}));

router.get('/products', (req, res) => {
  const products = db.prepare(`SELECT p.*,c.name_en category_en,c.name_zh category_zh FROM products p LEFT JOIN categories c ON c.id=p.category_id ORDER BY p.id DESC`).all();
  const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
  res.render('admin/products', { pageTitle: 'Products', products, categories, statusLabel });
});
router.get('/product/new', (req, res) => {
  const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
  res.render('admin/product-form', { pageTitle: 'New product', product: null, categories });
});
router.post('/product', uploadImages('images', 10), asyncRoute(async (req, res) => {
  await fillTranslations(req.body);
  let slug = String(req.body.slug || req.body.name_en || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) slug = 'product-' + Date.now();
  // Deduplicate slug
  const slugExists = db.prepare('SELECT id FROM products WHERE slug=?').get(slug);
  if (slugExists) slug = slug + '-' + Date.now().toString(36);
  const images = (req.files || []).map(f => '/uploads/' + path.basename(f.filename));
  const existingImages = (req.body.existing_images || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!validateProductFields(req, res)) return res.redirect('/admin/product/new');
  const now = utcNow();
  try {
    db.prepare(`INSERT INTO products (slug,sku,name_en,name_zh,desc_en,desc_zh,price_cents,compare_at_cents,stock,weight_g,category_id,images_json,status,flash_active,flash_price_cents,flash_start,flash_end,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(slug, String(req.body.sku || ''), String(req.body.name_en || ''), String(req.body.name_zh || ''),
        String(req.body.desc_en || ''), String(req.body.desc_zh || ''), Math.round(Number(req.body.price) * 100) || 0,
        Math.round(Number(req.body.compare_at) * 100) || 0, Math.max(0, Number(req.body.stock) || 0), Math.max(0, Number(req.body.weight_g) || 0),
        Number(req.body.category_id) || null,
        JSON.stringify([...images, ...existingImages]), req.body.status || 'active', req.body.flash_active ? 1 : 0,
        Math.round(Number(req.body.flash_price) * 100) || 0, toUtcIso(req.body.flash_start), toUtcIso(req.body.flash_end), now, now);
    adminLog(req, 'product', 'Product created', { slug });
    setFlash(res, 'success', 'Product created');
    res.redirect('/admin/products');
  } catch (err) {
    log('error', 'product', 'Product creation failed: ' + err.message, { slug, stack: err.stack?.slice(0, 500) }, clientIp(req), 'admin', req.admin.id);
    setFlash(res, 'error', 'Product creation failed: ' + err.message);
    res.redirect('/admin/product/new');
  }
}));
router.get('/product/:id/edit', (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id=?').get(Number(req.params.id));
  if (!product) return res.status(404).send('Not found');
  const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
  res.render('admin/product-form', { pageTitle: 'Edit product', product, categories, images: parseJson(product.images_json, []) });
});
router.post('/product/:id', uploadImages('images', 10), asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const product = db.prepare('SELECT * FROM products WHERE id=?').get(id);
  if (!product) return res.status(404).send('Not found');
  const images = (req.files || []).map(f => '/uploads/' + path.basename(f.filename));
  const existing = (req.body.existing_images || '').split(',').map(s => s.trim()).filter(Boolean);
  await fillTranslations(req.body);
  if (!validateProductFields(req, res)) return res.redirect('/admin/product/' + id + '/edit');
  try {
    db.prepare(`UPDATE products SET sku=?,name_en=?,name_zh=?,desc_en=?,desc_zh=?,price_cents=?,compare_at_cents=?,stock=?,weight_g=?,category_id=?,images_json=?,status=?,flash_active=?,flash_price_cents=?,flash_start=?,flash_end=?,updated_at=? WHERE id=?`)
      .run(String(req.body.sku || ''), String(req.body.name_en || ''), String(req.body.name_zh || ''),
        String(req.body.desc_en || ''), String(req.body.desc_zh || ''), Math.round(Number(req.body.price) * 100) || 0,
        Math.round(Number(req.body.compare_at) * 100) || 0, Math.max(0, Number(req.body.stock) || 0), Math.max(0, Number(req.body.weight_g) || 0),
        Number(req.body.category_id) || null,
        JSON.stringify([...existing, ...images]), req.body.status || 'active', req.body.flash_active ? 1 : 0,
        Math.round(Number(req.body.flash_price) * 100) || 0, toUtcIso(req.body.flash_start), toUtcIso(req.body.flash_end), utcNow(), id);
    adminLog(req, 'product', 'Product updated', { id });
    setFlash(res, 'success', 'Saved');
    res.redirect('/admin/products');
  } catch (err) {
    log('error', 'product', 'Product update failed: ' + err.message, { id, stack: err.stack?.slice(0, 500) }, clientIp(req), 'admin', req.admin.id);
    setFlash(res, 'error', 'Product update failed: ' + err.message);
    res.redirect('/admin/product/' + id + '/edit');
  }
}));
router.post('/product/:id/toggle', (req, res) => {
  const p = db.prepare('SELECT id,status FROM products WHERE id=?').get(Number(req.params.id));
  if (p) db.prepare('UPDATE products SET status=?,updated_at=? WHERE id=?').run(p.status === 'active' ? 'inactive' : 'active', utcNow(), p.id);
  adminLog(req, 'product', 'Product visibility toggled', { id: p?.id });
  res.redirect('/admin/products');
});
router.post('/product/:id/flash', (req, res) => {
  const p = db.prepare('SELECT id,flash_active FROM products WHERE id=?').get(Number(req.params.id));
  if (p) db.prepare('UPDATE products SET flash_active=?,updated_at=? WHERE id=?').run(p.flash_active ? 0 : 1, utcNow(), p.id);
  adminLog(req, 'product', 'Flash sale toggled', { id: p?.id });
  res.redirect('/admin/products');
});
router.post('/product/:id/stock', (req, res) => {
  const id = Number(req.params.id);
  const stock = Math.max(0, Number(req.body.stock) || 0);
  db.prepare('UPDATE products SET stock=?,updated_at=? WHERE id=?').run(stock, utcNow(), id);
  // Warn if there are pending orders reserving stock for this product, so the
  // operator knows the manual value may not match reservations.
  const reserved = db.prepare(`SELECT COUNT(*) n FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE oi.product_id=? AND o.status='pending' AND o.stock_reserved=1`).get(id).n;
  adminLog(req, 'inventory', 'Stock adjusted', { id, stock, pending_reserved_orders: reserved });
  if (reserved > 0) setFlash(res, 'success', `Stock updated. Note: ${reserved} pending order(s) currently reserve this product.`);
  else setFlash(res, 'success', 'Stock updated');
  res.redirect('/admin/products');
});
router.post('/product/:id/delete', (req, res) => {
  const id = Number(req.params.id);
  const orderRefs = db.prepare('SELECT COUNT(*) n FROM order_items WHERE product_id=?').get(id).n;
  if (orderRefs > 0) {
    // Keep the row for historical order integrity; unlist it instead of hard-deleting.
    db.prepare("UPDATE products SET status='inactive', updated_at=? WHERE id=?").run(utcNow(), id);
    adminLog(req, 'product', 'Product referenced by orders, unlisted instead of deleted', { id, orderRefs });
    setFlash(res, 'error', `This product appears in ${orderRefs} order(s) and cannot be deleted. It has been hidden from the storefront instead.`);
    return res.redirect('/admin/products');
  }
  const product = db.prepare('SELECT * FROM products WHERE id=?').get(id);
  const images = parseJson(product?.images_json, []);
  db.prepare('DELETE FROM products WHERE id=?').run(id);
  // Remove now-orphaned upload files (kept if another product still references them).
  for (const img of images) {
    const src = path.basename(img);
    const full = path.join(UPLOAD_DIR, src);
    if (src && !src.startsWith('demo-') && fs.existsSync(full)) {
      const stillUsed = db.prepare('SELECT COUNT(*) n FROM products WHERE images_json LIKE ?').get('%' + src + '%').n;
      if (!stillUsed) fs.unlinkSync(full);
    }
  }
  adminLog(req, 'product', 'Product deleted', { id });
  setFlash(res, 'success', 'Deleted');
  res.redirect('/admin/products');
});

router.post('/api/translate', asyncRoute(async (req, res) => {
  const text = String(req.body.text || '').slice(0, 1000);
  const from = req.body.from === 'zh' ? 'zh' : 'en';
  const to = req.body.to === 'en' ? 'en' : 'zh';
  res.json({ text: await translateText(text, from, to) });
}));

router.get('/product/:id/images', (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id=?').get(Number(req.params.id));
  if (!product) return res.status(404).send('Not found');
  res.render('admin/product-images', {
    pageTitle: 'Product images', product,
    images: parseJson(product.images_json, []).map(src => ({ src, exists: fs.existsSync(path.join(__dirname, '..', '..', 'public', src)) }))
  });
});
router.post('/product/:id/images/delete', (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id=?').get(Number(req.params.id));
  if (!product) return res.status(404).send('Not found');
  const src = path.basename(String(req.body.image || ''));
  const images = parseJson(product.images_json, []).filter(i => path.basename(i) !== src);
  db.prepare('UPDATE products SET images_json=?,updated_at=? WHERE id=?').run(JSON.stringify(images), utcNow(), product.id);
  const full = path.join(UPLOAD_DIR, src);
  if (src && !src.startsWith('demo-') && fs.existsSync(full)) {
    const stillUsed = db.prepare('SELECT COUNT(*) n FROM products WHERE images_json LIKE ?').get('%' + src + '%').n;
    if (!stillUsed) fs.unlinkSync(full);
  }
  adminLog(req, 'product', 'Product image removed', { id: product.id, image: src });
  setFlash(res, 'success', 'Image removed');
  res.redirect('/admin/product/' + product.id + '/images');
});

router.get('/categories', (req, res) => {
  const categories = db.prepare(`SELECT c.*,(SELECT COUNT(*) FROM products p WHERE p.category_id=c.id) product_count FROM categories c ORDER BY c.sort_order`).all();
  res.render('admin/categories', { pageTitle: 'Categories', categories });
});
router.post('/category', asyncRoute(async (req, res) => {
  await fillTranslations(req.body, ['name', 'description']);
  const slug = String(req.body.slug || '').toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'cat-' + Date.now();
  db.prepare('INSERT INTO categories (slug,name_en,name_zh,description_en,description_zh,sort_order) VALUES (?,?,?,?,?,?)')
    .run(slug, String(req.body.name_en || ''), String(req.body.name_zh || ''),
      String(req.body.description_en || ''), String(req.body.description_zh || ''), Number(req.body.sort_order) || 0);
  adminLog(req, 'product', 'Category created', { slug });
  res.redirect('/admin/categories');
}));
router.post('/category/:id', asyncRoute(async (req, res) => {
  await fillTranslations(req.body, ['name', 'description']);
  const id = Number(req.params.id);
  const slug = String(req.body.slug || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  db.prepare(`UPDATE categories SET slug=COALESCE(NULLIF(?,'') ,slug),name_en=?,name_zh=?,description_en=?,description_zh=?,sort_order=?,active=? WHERE id=?`)
    .run(slug, String(req.body.name_en || ''), String(req.body.name_zh || ''),
      String(req.body.description_en || ''), String(req.body.description_zh || ''),
      Number(req.body.sort_order) || 0, req.body.active ? 1 : 0, id);
  adminLog(req, 'product', 'Category updated', { id });
  res.redirect('/admin/categories');
}));
router.post('/category/:id/delete', (req, res) => {
  const id = Number(req.params.id);
  const count = db.prepare('SELECT COUNT(*) n FROM products WHERE category_id=?').get(id).n;
  if (count > 0) {
    setFlash(res, 'error', `Cannot delete: ${count} product(s) are assigned to this category. Reassign or delete them first.`);
    return res.redirect('/admin/categories');
  }
  db.prepare('DELETE FROM categories WHERE id=?').run(id);
  adminLog(req, 'product', 'Category deleted', { id });
  setFlash(res, 'success', 'Category deleted');
  res.redirect('/admin/categories');
});

router.get('/orders', (req, res) => {
  const filter = String(req.query.status || '');
  const rows = filter === 'open'
    ? db.prepare("SELECT * FROM orders WHERE status IN ('pending','paid','processing') ORDER BY id DESC").all()
    : filter
      ? db.prepare('SELECT * FROM orders WHERE status=? ORDER BY id DESC').all(filter)
      : db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 300').all();
  res.render('admin/orders', { pageTitle: 'Orders', orders: rows, filter, statusLabel });
});
router.get('/order/:id', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(Number(req.params.id));
  if (!order) return res.status(404).send('Not found');
  const items = db.prepare('SELECT * FROM order_items WHERE order_id=?').all(order.id);
  const payments = db.prepare('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC').all(order.id);
  const refunds = db.prepare('SELECT * FROM refunds WHERE order_id=? ORDER BY id DESC').all(order.id);
  const returns = db.prepare('SELECT * FROM returns WHERE order_id=? ORDER BY id DESC').all(order.id);
  const events = db.prepare('SELECT * FROM tracking_events WHERE order_id=? ORDER BY event_time DESC').all(order.id);
  res.render('admin/order', { pageTitle: 'Order ' + order.order_no, order, items, payments, refunds, returns, events, carriers: CARRIERS, statusLabel });
});
router.post('/order/:id/status', asyncRoute(async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(Number(req.params.id));
  if (!order) return res.status(404).send('Not found');
  const status = String(req.body.status || '');
  // 'refunded' is only ever set by the refund flows, never by hand.
  const allowed = ['paid', 'processing', 'shipped', 'completed', 'cancelled'];
  if (!allowed.includes(status)) return res.status(400).send('Invalid status');
  if (['cancelled', 'refunded'].includes(order.status)) {
    setFlash(res, 'error', 'Cancelled or refunded orders cannot change status'); return res.redirect('/admin/order/' + order.id);
  }
  const trackingNo = String(req.body.tracking_no || '').trim().slice(0, 100);
  const carrier = String(req.body.carrier || '').trim().slice(0, 60);
  if (status === 'shipped' && !trackingNo) { setFlash(res, 'error', 'Tracking number is required when shipping'); return res.redirect('/admin/order/' + order.id); }
  try {
    if (status === 'paid') {
      // Manual payment confirmation (e.g. bank transfer): confirm the payment
      // row and reserve stock for legacy orders inside one transaction.
      if (order.status !== 'pending') { setFlash(res, 'error', 'Only pending orders can be marked paid'); return res.redirect('/admin/order/' + order.id); }
      transaction(() => {
        db.prepare("UPDATE orders SET status='paid', paid_at=? WHERE id=? AND status='pending'").run(utcNow(), order.id);
        reserveStock(order.id);
        const payment = db.prepare('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1').get(order.id);
        if (payment) db.prepare("UPDATE payments SET status='paid', mode=COALESCE(NULLIF(mode,''),'manual'), updated_at=? WHERE id=?").run(utcNow(), payment.id);
      });
    } else if (status === 'shipped') {
      db.prepare("UPDATE orders SET status=?,tracking_no=?,carrier=?,shipped_at=COALESCE(shipped_at,?) WHERE id=?")
        .run(status, trackingNo, carrier, utcNow(), order.id);
      addTrackingEvent(order.id, { status: 'shipped', description: 'Order handed to carrier', location: '', event_time: utcNow(), source: 'admin' });
      // Notify the customer their order shipped (carrier + tracking number).
      const shippedOrder = db.prepare('SELECT * FROM orders WHERE id=?').get(order.id);
      sendShippingNotice(shippedOrder).catch(err => log('warn', 'mail', 'Shipping notification failed: ' + err.message, { order_no: order.order_no }, clientIp(req), 'admin', req.admin.id));
    } else {
      if (status === 'cancelled' && order.status === 'paid') {
        setFlash(res, 'error', 'Refund this paid order before cancelling it'); return res.redirect('/admin/order/' + order.id);
      }
      transaction(() => {
        db.prepare(`UPDATE orders SET status=?,completed_at=CASE WHEN ?='completed' THEN ? ELSE completed_at END,
          cancelled_at=CASE WHEN ?='cancelled' THEN ? ELSE cancelled_at END WHERE id=?`)
          .run(status, status, utcNow(), status, utcNow(), order.id);
        if (status === 'cancelled') releaseStock(order.id);
      });
    }
  } catch (err) {
    if (err.code === 'INSUFFICIENT_STOCK') {
      setFlash(res, 'error', 'Insufficient stock to confirm this order'); return res.redirect('/admin/order/' + order.id);
    }
    throw err;
  }
  adminLog(req, 'order', 'Order status changed', { order_no: order.order_no, status, tracking_no: trackingNo });
  setFlash(res, 'success', 'Order updated');
  res.redirect('/admin/order/' + order.id);
}));
router.post('/order/:id/tracking-event', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(Number(req.params.id));
  if (!order) return res.status(404).send('Not found');
  addTrackingEvent(order.id, {
    status: String(req.body.status || '').slice(0, 40),
    description: String(req.body.description || '').slice(0, 300),
    location: String(req.body.location || '').slice(0, 100),
    event_time: req.body.event_time || utcNow(), source: 'admin'
  });
  adminLog(req, 'shipping', 'Tracking event added', { order_id: order.id });
  res.redirect('/admin/order/' + order.id);
});
router.post('/order/:id/refund', asyncRoute(async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(Number(req.params.id));
  const payment = db.prepare("SELECT * FROM payments WHERE order_id=? AND status='paid' ORDER BY id DESC LIMIT 1").get(order?.id);
  if (!order || !payment) { setFlash(res, 'error', 'No paid payment found'); return res.redirect('/admin/orders'); }
  const max = db.prepare("SELECT COALESCE(SUM(amount_cents),0) n FROM refunds WHERE payment_id=? AND status IN ('processing','refunded')").get(payment.id).n;
  const remaining = payment.amount_cents - max;
  // Empty amount means "full remaining refund"; a zero/negative/invalid value is rejected.
  let amount;
  if (req.body.amount === undefined || req.body.amount === '') {
    amount = remaining;
  } else {
    amount = Math.min(remaining, Math.round(Number(req.body.amount) * 100));
  }
  if (!Number.isFinite(amount) || amount <= 0) { setFlash(res, 'error', 'Invalid refund amount'); return res.redirect('/admin/order/' + order.id); }
  const reason = String(req.body.reason || '').slice(0, 500);
  const info = db.prepare('INSERT INTO refunds (payment_id,order_id,amount_cents,reason,status,created_at) VALUES (?,?,?,?,\'processing\',?)')
    .run(payment.id, order.id, amount, reason, utcNow());
  const refundId = Number(info.lastInsertRowid);
  try {
    // Providers without a refund API (demo, manual, hosted-page gateways) are settled locally.
    const ref = ['stripe', 'paypal'].includes(payment.provider)
      ? await refundPayment(payment, amount, reason)
      : 'manual-' + refundId;
    transaction(() => {
      db.prepare("UPDATE refunds SET status='refunded',provider_ref=? WHERE id=?").run(ref, refundId);
      // Only fully refunded payments flip the order to 'refunded'; partial refunds keep it paid.
      updateOrderAfterRefund(order.id, payment);
    });
    setFlash(res, 'success', 'Refund completed: ' + ref);
  } catch (err) {
    db.prepare("UPDATE refunds SET status='failed',reason=? WHERE id=?").run(reason + ' | ' + err.message, refundId);
    log('error', 'refund', 'Refund failed: ' + err.message, { order_id: order.id }, clientIp(req), 'admin', req.admin.id);
    setFlash(res, 'error', 'Refund failed: ' + err.message);
  }
  res.redirect('/admin/order/' + order.id);
}));

const RETURN_STATUSES = ['pending', 'approved', 'rejected', 'shipped', 'received', 'refunded', 'closed'];
router.get('/returns', (req, res) => {
  const filter = String(req.query.status || '');
  const rows = RETURN_STATUSES.includes(filter)
    ? db.prepare('SELECT r.*,o.order_no FROM returns r JOIN orders o ON o.id=r.order_id WHERE r.status=? ORDER BY r.id DESC').all(filter)
    : db.prepare('SELECT r.*,o.order_no FROM returns r JOIN orders o ON o.id=r.order_id ORDER BY r.id DESC').all();
  const counts = { total: rows.length };
  for (const s of RETURN_STATUSES) counts[s] = 0;
  for (const r of db.prepare('SELECT status,COUNT(*) n FROM returns GROUP BY status').all()) counts[r.status] = r.n;
  res.render('admin/returns', { pageTitle: 'Returns', returns: rows, statusLabel, filter, counts, statuses: RETURN_STATUSES });
});
router.get('/return/:id', (req, res) => {
  const r = db.prepare('SELECT r.*,o.order_no FROM returns r JOIN orders o ON o.id=r.order_id WHERE r.id=?').get(Number(req.params.id));
  if (!r) return res.status(404).send('Not found');
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(r.order_id);
  const payment = db.prepare("SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1").get(r.order_id);
  const refunds = db.prepare('SELECT * FROM refunds WHERE order_id=? ORDER BY id DESC').all(r.order_id);
  res.render('admin/return', { pageTitle: 'Return ' + r.rma_no, r, items: parseJson(r.items_json, []), order, payment, refunds, statusLabel });
});
router.post('/return/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body.status || '');
  const allowed = ['pending', 'approved', 'rejected', 'shipped', 'received', 'refunded', 'closed'];
  if (!allowed.includes(status)) return res.status(400).send('Invalid status');
  // Save carrier/tracking/resolution too so the customer can see return
  // shipping info and the chosen resolution on their account page.
  const carrier = String(req.body.carrier || '').trim().slice(0, 60);
  const trackingNo = String(req.body.tracking_no || '').trim().slice(0, 100);
  const resolution = ['refund', 'replacement', 'repair'].includes(String(req.body.resolution || ''))
    ? String(req.body.resolution) : 'refund';
  db.prepare('UPDATE returns SET status=?,admin_note=?,carrier=?,tracking_no=?,resolution=?,updated_at=? WHERE id=?')
    .run(status, String(req.body.admin_note || '').slice(0, 1000), carrier, trackingNo, resolution, utcNow(), id);
  adminLog(req, 'return', 'Return status changed', { id, status, resolution });
  setFlash(res, 'success', 'Return updated');
  res.redirect('/admin/return/' + id);
});
router.post('/return/:id/refund', asyncRoute(async (req, res) => {
  const r = db.prepare('SELECT * FROM returns WHERE id=?').get(Number(req.params.id));
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(r?.order_id);
  const payment = db.prepare("SELECT * FROM payments WHERE order_id=? AND status='paid' ORDER BY id DESC LIMIT 1").get(r?.order_id);
  if (!r || !order || !payment) { setFlash(res, 'error', 'Payment not found'); return res.redirect('/admin/returns'); }
  if (r.status === 'refunded') { setFlash(res, 'error', 'This return has already been refunded'); return res.redirect('/admin/return/' + r.id); }
  const items = parseJson(r.items_json, []);
  const refundCents = items.reduce((a, it) => {
    const row = db.prepare('SELECT price_cents FROM order_items WHERE id=?').get(it.id);
    return a + (row?.price_cents || 0) * (it.qty || 1);
  }, 0);
  const already = db.prepare("SELECT COALESCE(SUM(amount_cents),0) n FROM refunds WHERE payment_id=? AND status IN ('processing','refunded')").get(payment.id).n;
  const amount = Math.min(refundCents, payment.amount_cents - already);
  if (amount <= 0) { setFlash(res, 'error', 'Nothing left to refund'); return res.redirect('/admin/return/' + r.id); }
  let info;
  try {
    // return_id has a unique index, so a return can never be refunded twice.
    info = db.prepare("INSERT INTO refunds (payment_id,order_id,return_id,amount_cents,reason,status,created_at) VALUES (?,?,?,?,?,'processing',?)")
      .run(payment.id, order.id, r.id, amount, 'Return ' + r.rma_no, utcNow());
  } catch (err) {
    setFlash(res, 'error', 'This return already has a refund record'); return res.redirect('/admin/return/' + r.id);
  }
  const refundId = Number(info.lastInsertRowid);
  try {
    const ref = ['stripe', 'paypal'].includes(payment.provider)
      ? await refundPayment(payment, amount, 'Return ' + r.rma_no)
      : 'manual-' + refundId;
    transaction(() => {
      db.prepare("UPDATE refunds SET status='refunded',provider_ref=? WHERE id=?").run(ref, refundId);
      db.prepare("UPDATE returns SET status='refunded',updated_at=? WHERE id=?").run(utcNow(), r.id);
      // Restock exactly once per return, even if the route is retried.
      const marked = db.prepare("UPDATE returns SET stock_restored_at=? WHERE id=? AND stock_restored_at IS NULL").run(utcNow(), r.id);
      if (marked.changes === 1) {
        for (const it of items) db.prepare('UPDATE products SET stock=stock+?,updated_at=? WHERE id=?').run(it.qty || 1, utcNow(), it.product_id);
      }
      updateOrderAfterRefund(order.id, payment);
    });
    adminLog(req, 'refund', 'Return refunded', { rma: r.rma_no, amount_cents: amount });
    setFlash(res, 'success', 'Refund completed');
  } catch (err) {
    db.prepare("UPDATE refunds SET status='failed',reason=? WHERE id=?").run(err.message, refundId);
    setFlash(res, 'error', 'Refund failed: ' + err.message);
  }
  res.redirect('/admin/return/' + r.id);
}));

router.get('/users', (req, res) => {
  const users = db.prepare('SELECT * FROM users ORDER BY id DESC').all();
  res.render('admin/users', { pageTitle: 'Customers', users });
});
router.get('/user/:id', (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(Number(req.params.id));
  if (!user) return res.status(404).send('Not found');
  const orders = db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC').all(user.id);
  const returns = db.prepare('SELECT * FROM returns WHERE user_id=? ORDER BY id DESC').all(user.id);
  // Activity log for this customer: every action logged with actor_type='user'
  // and this id (sign-in, failed login, order, payment, review, support, ...).
  const activity = db.prepare("SELECT * FROM logs WHERE actor_type='user' AND actor_id=? ORDER BY id DESC LIMIT 200").all(user.id);
  res.render('admin/user', { pageTitle: 'Customer ' + user.email, user, orders, returns, activity });
});
router.post('/user/:id/status', (req, res) => {
  const id = Number(req.params.id);
  db.prepare('UPDATE users SET status=? WHERE id=?').run(req.body.status === 'active' ? 'active' : 'disabled', id);
  adminLog(req, 'user', 'Customer status changed', { id, status: req.body.status });
  setFlash(res, 'success', 'Saved');
  res.redirect('/admin/user/' + id);
});
router.post('/user/:id/delete', (req, res) => {
  const id = Number(req.params.id);
  const orderCount = db.prepare('SELECT COUNT(*) n FROM orders WHERE user_id=?').get(id).n;
  if (orderCount > 0) {
    // Keep the customer row so their orders stay linked; disable instead of
    // hard-deleting (same policy as products referenced by orders).
    db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(id);
    adminLog(req, 'user', 'Customer with orders disabled instead of deleted', { id, orders: orderCount });
    setFlash(res, 'error', `This customer has ${orderCount} order(s) and cannot be deleted. Their account has been disabled instead.`);
    return res.redirect('/admin/users');
  }
  db.prepare('DELETE FROM users WHERE id=?').run(id);
  db.prepare("DELETE FROM sessions WHERE kind='user' AND ref_id=?").run(id);
  adminLog(req, 'user', 'Customer deleted', { id });
  setFlash(res, 'success', 'Deleted');
  res.redirect('/admin/users');
});
// Customer passwords are stored only as one-way hashes. There is deliberately
// no endpoint to reveal them; support should trigger a password reset instead.

const SUPPORT_STATUSES = ['open', 'in_progress', 'resolved', 'closed'];
router.get('/support', (req, res) => {
  const filter = String(req.query.status || '');
  const tickets = SUPPORT_STATUSES.includes(filter)
    ? db.prepare('SELECT t.*,u.name FROM support_tickets t LEFT JOIN users u ON u.id=t.user_id WHERE t.status=? ORDER BY t.id DESC').all(filter)
    : db.prepare('SELECT t.*,u.name FROM support_tickets t LEFT JOIN users u ON u.id=t.user_id ORDER BY t.id DESC').all();
  const counts = { open: 0, in_progress: 0, resolved: 0, closed: 0, total: 0 };
  for (const s of db.prepare('SELECT status,COUNT(*) n FROM support_tickets GROUP BY status').all()) {
    if (s.status in counts) counts[s.status] = s.n;
    counts.total += s.n;
  }
  res.render('admin/support', { pageTitle: 'Support tickets', tickets, filter, counts, statuses: SUPPORT_STATUSES });
});
router.post('/support/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body.status || 'open');
  if (!SUPPORT_STATUSES.includes(status)) { setFlash(res, 'error', 'Invalid status'); return res.redirect('/admin/support'); }
  db.prepare('UPDATE support_tickets SET status=?,admin_note=? WHERE id=?')
    .run(status, String(req.body.admin_note || '').slice(0, 1000), id);
  adminLog(req, 'support', 'Support ticket updated', { id, status });
  setFlash(res, 'success', 'Saved');
  res.redirect('/admin/support' + (req.query.filter ? '?status=' + encodeURIComponent(req.query.filter) : ''));
});

router.get('/admins', (req, res) => {
  res.render('admin/admins', { pageTitle: 'Admin accounts', admins: db.prepare('SELECT * FROM admins ORDER BY id').all() });
});
router.post('/admins', (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!username || password.length < 8) { setFlash(res, 'error', 'Username required and password must be 8+ characters'); return res.redirect('/admin/admins'); }
  if (db.prepare('SELECT id FROM admins WHERE username=?').get(username)) { setFlash(res, 'error', 'Username exists'); return res.redirect('/admin/admins'); }
  const selected = Array.isArray(req.body.permissions) ? req.body.permissions : req.body.permissions ? [req.body.permissions] : [];
  const role = req.body.role === 'superadmin' && req.admin.role === 'superadmin' ? 'superadmin' : 'admin';
  db.prepare('INSERT INTO admins (username,password_hash,display_name,role,permissions_json,created_at) VALUES (?,?,?,?,?,?)')
    .run(username, hashPassword(password), String(req.body.display_name || username), role, JSON.stringify(selected), utcNow());
  adminLog(req, 'security', 'Admin account created', { username, role, permissions: selected });
  setFlash(res, 'success', 'Created');
  res.redirect('/admin/admins');
});
router.post('/admins/:id/toggle', (req, res) => {
  const id = Number(req.params.id);
  const a = db.prepare('SELECT * FROM admins WHERE id=?').get(id);
  if (a && a.id === req.admin.id && a.active) { setFlash(res, 'error', 'You cannot disable your own account'); return res.redirect('/admin/admins'); }
  if (a && a.role === 'superadmin' && a.active) {
    const superCount = db.prepare("SELECT COUNT(*) n FROM admins WHERE role='superadmin' AND active=1").get().n;
    if (superCount <= 1) { setFlash(res, 'error', 'Cannot disable the last active superadmin'); return res.redirect('/admin/admins'); }
  }
  if (a) db.prepare('UPDATE admins SET active=? WHERE id=?').run(a.active ? 0 : 1, id);
  adminLog(req, 'security', 'Admin account toggled', { id });
  res.redirect('/admin/admins');
});
router.post('/admins/:id/password', (req, res) => {
  const password = String(req.body.password || '');
  if (password.length < 8) { setFlash(res, 'error', 'Password must be 8+ characters'); return res.redirect('/admin/admins'); }
  db.prepare('UPDATE admins SET password_hash=? WHERE id=?').run(hashPassword(password), Number(req.params.id));
  adminLog(req, 'security', 'Admin password changed', { id: Number(req.params.id) });
  setFlash(res, 'success', 'Saved');
  res.redirect('/admin/admins');
});
router.post('/admins/:id/permissions', (req, res) => {
  const id = Number(req.params.id);
  const target = db.prepare('SELECT * FROM admins WHERE id=?').get(id);
  if (!target) return res.status(404).send('Not found');
  if (target.role === 'superadmin' && req.admin.role !== 'superadmin') {
    setFlash(res, 'error', 'Only a superadmin can edit superadmin permissions'); return res.redirect('/admin/admins');
  }
  const selected = Array.isArray(req.body.permissions) ? req.body.permissions : req.body.permissions ? [req.body.permissions] : [];
  db.prepare('UPDATE admins SET permissions_json=? WHERE id=?').run(JSON.stringify(selected), id);
  adminLog(req, 'security', 'Admin permissions updated', { id, permissions: selected });
  setFlash(res, 'success', 'Permissions saved');
  res.redirect('/admin/admins');
});
router.post('/admins/:id/delete', (req, res) => {
  const id = Number(req.params.id);
  if (id === req.admin.id) { setFlash(res, 'error', 'You cannot delete your own account'); return res.redirect('/admin/admins'); }
  const target = db.prepare('SELECT * FROM admins WHERE id=?').get(id);
  if (target && target.role === 'superadmin') {
    const superCount = db.prepare("SELECT COUNT(*) n FROM admins WHERE role='superadmin' AND active=1").get().n;
    if (superCount <= 1) { setFlash(res, 'error', 'Cannot delete the last active superadmin'); return res.redirect('/admin/admins'); }
  }
  db.prepare('DELETE FROM admins WHERE id=?').run(id);
  db.prepare("DELETE FROM sessions WHERE kind='admin' AND ref_id=?").run(id);
  adminLog(req, 'security', 'Admin account deleted', { id });
  res.redirect('/admin/admins');
});

router.get('/announcements', (req, res) => {
  res.render('admin/announcements', { pageTitle: 'Announcements', items: db.prepare('SELECT * FROM announcements ORDER BY id DESC').all() });
});

router.post('/announcements', asyncRoute(async (req, res) => {
  await fillTranslations(req.body, ['title', 'body']);
  db.prepare(`INSERT INTO announcements (title_en,title_zh,body_en,body_zh,active,start_at,end_at,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(String(req.body.title_en || ''), String(req.body.title_zh || ''), String(req.body.body_en || ''), String(req.body.body_zh || ''),
      req.body.active ? 1 : 0, toUtcIso(req.body.start_at), toUtcIso(req.body.end_at), utcNow());
  adminLog(req, 'content', 'Announcement created', {});
  setFlash(res, 'success', 'Saved');
  res.redirect('/admin/announcements');
}));
router.post('/announcements/:id', asyncRoute(async (req, res) => {
  await fillTranslations(req.body, ['title', 'body']);
  db.prepare(`UPDATE announcements SET title_en=?,title_zh=?,body_en=?,body_zh=?,active=?,start_at=?,end_at=? WHERE id=?`)
    .run(String(req.body.title_en || ''), String(req.body.title_zh || ''), String(req.body.body_en || ''), String(req.body.body_zh || ''),
      req.body.active ? 1 : 0, toUtcIso(req.body.start_at), toUtcIso(req.body.end_at), Number(req.params.id));
  adminLog(req, 'content', 'Announcement updated', { id: Number(req.params.id) });
  setFlash(res, 'success', 'Saved');
  res.redirect('/admin/announcements');
}));
router.post('/announcements/:id/delete', (req, res) => {
  db.prepare('DELETE FROM announcements WHERE id=?').run(Number(req.params.id));
  res.redirect('/admin/announcements');
});

router.get('/reviews', (req, res) => {
  res.render('admin/reviews', { pageTitle: 'Reviews', reviews: db.prepare('SELECT r.*,p.name_en AS product_name,p.name_zh AS product_name_zh,p.slug AS product_slug,u.name AS user_name,u.email AS user_email FROM reviews r LEFT JOIN products p ON p.id=r.product_id LEFT JOIN users u ON u.id=r.user_id ORDER BY r.id DESC').all() });
});
router.post('/reviews/:id/toggle', (req, res) => {
  const r = db.prepare('SELECT * FROM reviews WHERE id=?').get(Number(req.params.id));
  if (r) db.prepare('UPDATE reviews SET status=? WHERE id=?').run(r.status === 'visible' ? 'hidden' : 'visible', r.id);
  res.redirect('/admin/reviews');
});
router.post('/reviews/:id/delete', (req, res) => {
  db.prepare('DELETE FROM reviews WHERE id=?').run(Number(req.params.id));
  adminLog(req, 'review', 'Review deleted', { id: Number(req.params.id) });
  res.redirect('/admin/reviews');
});

// ── Reconciliation (账单对账) ──
// Matches every payment against its order, line items and refunds so a finance
// operator can verify "who paid how much, when, for what, via which channel".
// Totals are aggregated in SQL (not from the paged rows) so they stay correct
// regardless of the 500-row display limit.
function reconciliationFilters(req) {
  const from = String(req.query.from || '');
  const to = String(req.query.to || '');
  const provider = String(req.query.provider || '');
  const status = String(req.query.status || '');
  const q = String(req.query.q || '').trim();
  const conditions = [], params = [];
  if (from) { conditions.push('o.paid_at >= ?'); params.push(toUtcIso(from + 'T00:00:00') || from); }
  if (to) { conditions.push('o.paid_at <= ?'); params.push(toUtcIso(to + 'T23:59:59') || to); }
  if (provider) { conditions.push('p.provider = ?'); params.push(provider); }
  if (q) { conditions.push('(o.order_no LIKE ? OR o.email LIKE ? OR u.name LIKE ? OR p.intent_id LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  return { from, to, provider, status, q, conditions, params };
}
router.get('/reconciliation', (req, res) => {
  const f = reconciliationFilters(req);
  const JOIN = 'FROM payments p LEFT JOIN orders o ON o.id=p.order_id LEFT JOIN users u ON u.id=o.user_id';

  // Payment totals (respects the status filter, aggregated in full).
  const payConds = [...f.conditions], payParams = [...f.params];
  if (f.status) { payConds.push('p.status = ?'); payParams.push(f.status); }
  const payWhere = payConds.length ? 'WHERE ' + payConds.join(' AND ') : '';
  const agg = db.prepare(`SELECT
      COUNT(*) AS total_count,
      SUM(CASE WHEN p.status='paid' THEN 1 ELSE 0 END) AS paid_count,
      SUM(CASE WHEN p.status='paid' THEN p.amount_cents ELSE 0 END) AS paid_cents,
      SUM(CASE WHEN p.status='failed' THEN 1 ELSE 0 END) AS failed_count,
      SUM(CASE WHEN p.status='created' THEN 1 ELSE 0 END) AS created_count
    ${JOIN} ${payWhere}`).get(...payParams);

  // Refund totals (status filter is a payment dimension, so it is excluded here;
  // only actual refunds in processing/refunded are counted).
  const refundConds = [...f.conditions, "r.status IN ('processing','refunded')"];
  const refundAgg = db.prepare(`SELECT
      COALESCE(SUM(r.amount_cents),0) AS refunded_cents, COUNT(*) AS refund_count
    FROM refunds r JOIN payments p ON p.id=r.payment_id LEFT JOIN orders o ON o.id=r.order_id LEFT JOIN users u ON u.id=o.user_id
    WHERE ${refundConds.join(' AND ')}`).get(...f.params);

  // Per-channel breakdown.
  const where = f.conditions.length ? 'WHERE ' + f.conditions.join(' AND ') : '';
  const byProvider = db.prepare(`SELECT p.provider,
      COUNT(*) AS total_count,
      SUM(CASE WHEN p.status='paid' THEN 1 ELSE 0 END) AS paid_count,
      SUM(CASE WHEN p.status='paid' THEN p.amount_cents ELSE 0 END) AS paid_cents
    ${JOIN} ${where} GROUP BY p.provider ORDER BY paid_cents DESC`).all(...f.params);

  const rows = db.prepare(`SELECT p.id AS payment_id, p.provider, p.intent_id, p.amount_cents, p.currency,
      p.status AS pay_status, p.mode, p.created_at AS pay_created_at, o.paid_at AS paid_at,
      o.id AS order_id, o.order_no, o.email, o.total_cents, o.status AS order_status, o.created_at AS order_created_at,
      u.name AS customer_name, u.id AS customer_id
    ${JOIN} ${payWhere} ORDER BY COALESCE(o.paid_at, p.created_at) DESC LIMIT 500`).all(...payParams);

  const providers = db.prepare('SELECT DISTINCT provider FROM payments ORDER BY provider').all().map(r => r.provider);
  const paidCents = agg.paid_cents || 0;
  const refundedCents = refundAgg.refunded_cents || 0;
  const totals = {
    total_count: agg.total_count || 0,
    paid_count: agg.paid_count || 0,
    paid_cents: paidCents,
    failed_count: agg.failed_count || 0,
    created_count: agg.created_count || 0,
    refunded_cents: refundedCents,
    refund_count: refundAgg.refund_count || 0,
    net_cents: paidCents - refundedCents
  };
  res.render('admin/reconciliation', {
    pageTitle: 'Reconciliation', rows, providers, byProvider,
    filter: { from: f.from, to: f.to, provider: f.provider, status: f.status, q: f.q }, totals,
    statusLabel, money: res.locals.money
  });
});

// CSV export for external audit / finance tooling. Same filters, full result set.
router.get('/reconciliation/export', (req, res) => {
  const f = reconciliationFilters(req);
  const payConds = [...f.conditions], payParams = [...f.params];
  if (f.status) { payConds.push('p.status = ?'); payParams.push(f.status); }
  const payWhere = payConds.length ? 'WHERE ' + payConds.join(' AND ') : '';
  const rows = db.prepare(`SELECT p.id AS payment_id, p.provider, p.intent_id, p.amount_cents, p.currency,
      p.status AS pay_status, p.mode, p.created_at AS pay_created_at, o.paid_at AS paid_at,
      o.order_no, o.email, o.total_cents, o.status AS order_status, u.name AS customer_name
    FROM payments p LEFT JOIN orders o ON o.id=p.order_id LEFT JOIN users u ON u.id=o.user_id
    ${payWhere} ORDER BY COALESCE(o.paid_at, p.created_at) DESC LIMIT 10000`).all(...payParams);
  const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const header = ['paid_at', 'provider', 'intent_id', 'order_no', 'customer_name', 'email', 'amount', 'currency', 'pay_status', 'order_status', 'order_total', 'amount_mismatch'].map(esc).join(',');
  const lines = rows.map(r => {
    const mismatch = r.pay_status === 'paid' && r.total_cents != null && Number(r.total_cents) !== Number(r.amount_cents) ? 'YES' : '';
    return [r.paid_at, r.provider, r.intent_id, r.order_no, r.customer_name, r.email, (r.amount_cents / 100).toFixed(2), r.currency, r.pay_status, r.order_status, (r.total_cents / 100).toFixed(2), mismatch].map(esc).join(',');
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="reconciliation-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send('\uFEFF' + [header, ...lines].join('\r\n'));
});

router.get('/api/reconciliation/:paymentId', (req, res) => {
  const id = Number(req.params.paymentId);
  const payment = db.prepare('SELECT * FROM payments WHERE id=?').get(id);
  if (!payment) return res.status(404).json({ error: 'Not found' });
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(payment.order_id);
  const items = db.prepare('SELECT * FROM order_items WHERE order_id=?').all(payment.order_id);
  const refunds = db.prepare('SELECT * FROM refunds WHERE payment_id=? ORDER BY id').all(id);
  const events = db.prepare('SELECT * FROM webhook_events WHERE provider=? ORDER BY id DESC LIMIT 10').all(payment.provider);
  // Attach Amsterdam-local display times so the client JS shows the shop timezone.
  res.json({
    payment: { ...payment, paid_at_local: amsterdamTime(payment.paid_at), created_at_local: amsterdamTime(payment.created_at) },
    order: order ? { ...order, paid_at_local: amsterdamTime(order.paid_at), created_at_local: amsterdamTime(order.created_at) } : null,
    items,
    refunds: refunds.map(r => ({ ...r, created_at_local: amsterdamTime(r.created_at) })),
    events: events.map(e => ({ id: e.id, event_id: e.event_id, created_at: e.created_at, created_at_local: amsterdamTime(e.created_at) }))
  });
});

router.get('/logs', (req, res) => {
  const level = String(req.query.level || '');
  const category = String(req.query.category || '');
  const conditions = [], params = [];
  if (level) { conditions.push('level=?'); params.push(level); }
  if (category) { conditions.push('category=?'); params.push(category); }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const logs = db.prepare(`SELECT * FROM logs ${where} ORDER BY id DESC LIMIT 300`).all(...params);
  const categories = db.prepare('SELECT DISTINCT category FROM logs ORDER BY category').all().map(r => r.category);
  res.render('admin/logs', { pageTitle: 'Logs', logs, categories, level, category });
});
router.post('/logs/clear', (req, res) => {
  const mode = String(req.body.mode || 'older');
  const days = Math.max(1, Math.min(3650, Number(req.body.days) || 30));
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  let condition = '', params = [];
  if (mode === 'all') { condition = ''; }
  else if (mode === 'info') { condition = "WHERE level='info'"; }
  else { condition = 'WHERE created_at<?'; params = [cutoff]; }
  const result = db.prepare(`DELETE FROM logs ${condition}`).run(...params);
  adminLog(req, 'logs', 'Logs cleared', { mode, days, removed: result.changes });
  setFlash(res, 'success', `${result.changes} log entries removed`);
  res.redirect('/admin/logs');
});

// Export logs as CSV for external audit / reconciliation.
router.get('/logs/export', (req, res) => {
  const level = String(req.query.level || '');
  const category = String(req.query.category || '');
  const conditions = [], params = [];
  if (level) { conditions.push('level=?'); params.push(level); }
  if (category) { conditions.push('category=?'); params.push(category); }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const rows = db.prepare(`SELECT * FROM logs ${where} ORDER BY id DESC LIMIT 10000`).all(...params);
  const esc = (v) => '"' + String(v ?? '').replaceAll('"', '""') + '"';
  const header = ['id', 'created_at', 'level', 'category', 'message', 'meta_json', 'ip', 'actor_type', 'actor_id'];
  const csv = [header.join(',')].concat(rows.map(r => header.map(h => esc(r[h])).join(','))).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="arvincommerce-logs.csv"');
  res.send('\uFEFF' + csv);
});

router.get('/analytics', (req, res) => {
  const range = Object.keys(ANALYTICS_RANGES).includes(req.query.range) ? req.query.range : '7d';
  const widgets = getSetting('analytics_widgets').split(',').filter(Boolean);
  res.render('admin/analytics', { pageTitle: 'Analytics', data: analytics(range), range, widgets });
});
router.post('/analytics/widgets', (req, res) => {
  const selected = ['visits', 'productviews', 'orders', 'revenue', 'topproducts', 'productviews_detail', 'geo', 'devices', 'hourdist', 'lowstock'].filter(k => req.body[k]);
  setSetting('analytics_widgets', selected.join(','));
  adminLog(req, 'settings', 'Analytics widgets updated', { selected });
  setFlash(res, 'success', 'Saved');
  res.redirect('/admin/analytics');
});

router.get('/settings', (req, res) => {
  res.render('admin/settings', { pageTitle: 'Settings', settings: getAllSettings() });
});
router.post('/settings', (req, res) => {
  const keys = ['site_name_en','site_name_zh','site_name_nl','site_name_de','site_name_fr','site_tagline_en','site_tagline_zh','site_tagline_nl','site_tagline_de','site_tagline_fr','site_base_url','currency','inactivity_period','pending_order_timeout_hours','maintenance_mode',
    'admin_email_en','admin_email_zh','shipping_flat_cents','free_shipping_threshold_cents','payment_provider','stripe_mode',
    'pay_stripe_enabled','pay_paypal_enabled','pay_worldfirst_enabled','pay_waffopancake_enabled',
    'stripe_secret_key','stripe_webhook_secret','paypal_mode','paypal_client_id','paypal_client_secret',
    'worldfirst_payment_url','worldfirst_secret_key','waffopancake_payment_url','waffopancake_token',
    'pay_alipay_enabled','pay_alipay_url','pay_alipay_key','pay_wechat_enabled','pay_wechat_url','pay_wechat_key','pay_card_enabled','pay_card_url','pay_card_key',
    'google_client_id','google_client_secret',
    'tracking_provider','tracking_api_key','anti_bot_enabled','anti_bot_rpm',
    'smtp_host','smtp_port','smtp_secure','smtp_user','smtp_password','smtp_from','translation_enabled',
    'alert_email','monitor_enabled','monitor_site_enabled','monitor_cpu_threshold','monitor_mem_threshold','monitor_disk_threshold'];
  const prevMaintenance = getSetting('maintenance_mode') === '1';
  for (const key of keys) {
    if (req.body[key] === undefined) continue;
    const value = Array.isArray(req.body[key]) ? req.body[key][req.body[key].length - 1] : req.body[key];
    setSetting(key, String(value).trim());
  }
  // Log an explicit, searchable entry when the maintenance toggle flips.
  const nowMaintenance = getSetting('maintenance_mode') === '1';
  if (prevMaintenance !== nowMaintenance) {
    adminLog(req, 'settings', nowMaintenance ? 'Maintenance mode ENABLED' : 'Maintenance mode DISABLED', {});
  }
  const period = getSetting('inactivity_period');
  if (period === 'never') {
    setSetting('login_notice_en', 'Your account is kept indefinitely and is never deleted for inactivity.');
    setSetting('login_notice_zh', '您的账号将被永久保留，不会因长期未登录而被删除。');
  } else {
    const periodText = { '6m': ['6 months','6 个月'], '1y': ['1 year','1 年'], '2y': ['2 years','2 年'], '3y': ['3 years','3 年'] }[period] || ['1 year','1 年'];
    setSetting('login_notice_en', `Accounts inactive for ${periodText[0]} are deleted automatically.`);
    setSetting('login_notice_zh', `连续 ${periodText[1]} 未登录的账号将被自动删除。`);
  }
  adminLog(req, 'settings', 'Settings updated', { keys: keys.length });
  setFlash(res, 'success', 'Saved');
  res.redirect('/admin/settings');
});

router.get('/system', asyncRoute(async (req, res) => {
  const status = await systemStatus();
  const backups = fs.readdirSync(BACKUP_DIR)
    .filter(n => fs.statSync(path.join(BACKUP_DIR, n)).isDirectory())
    .sort().reverse()
    .map(name => {
      const dir = path.join(BACKUP_DIR, name);
      let meta = null;
      try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch {}
      return {
        name,
        createdAt: (meta && meta.created_at) || name.replace(/(\d{2})-(\d{2})-(\d{3})Z$/, ':$1:$2.$3Z'),
        dbSize: (meta && meta.db_size) || 0,
        uploadsSize: (meta && meta.uploads_size) || 0,
        totalSize: (meta && meta.total_size) || dirSize(dir)
      };
    });
  res.render('admin/system', { pageTitle: 'System', status, backups, backupSize: dirSize(path.join(__dirname, '..', '..')) });
}));
function dirSize(dir) {
  let total = 0;
  try {
    const stat = fs.statSync(dir);
    if (stat.isFile()) return stat.size;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) total += dirSize(p);
      else total += fs.statSync(p).size;
    }
  } catch {}
  return total;
}
router.post('/backup', asyncRoute(async (req, res) => {
  const target = path.join(BACKUP_DIR, new Date().toISOString().replace(/[:.]/g, '-'));
  // Include the WAL/SHM sidecar files so the estimate reflects the real database size.
  const dbSize = ['shop.db', 'shop.db-wal', 'shop.db-shm']
    .reduce((sum, name) => sum + dirSize(path.join(DATA_DIR, name)), 0);
  const estimated = dbSize + dirSize(UPLOAD_DIR) + dirSize(BACKUP_DIR);
  let free = Infinity;
  try { const st = fs.statfsSync(BACKUP_DIR); free = st.bavail * st.bsize; } catch {}
  if (free < estimated * 1.2 + 100 * 1024 * 1024) {
    const message = `Not enough storage to back up. Required about ${(estimated / 1024 ** 3).toFixed(2)} GB (+20% margin), available ${(free / 1024 ** 3).toFixed(2)} GB. Delete old backups in System → Backups or expand the disk, then retry. No backup was created.`;
    log('warn', 'backup', message, { estimated, free }, clientIp(req), 'admin', req.admin.id);
    return res.status(400).json({ error: message });
  }
  try {
    fs.mkdirSync(target, { recursive: true });
    // 1. Full database snapshot.
    const dbFile = path.join(target, 'shop.db');
    db.exec(`VACUUM INTO '${dbFile.replaceAll("'", "''")}'`);
    // 2. Strip operational logs from the backup (logs are not part of the
    //    business data a restore needs, and can be 100+ MB).
    const { DatabaseSync } = require('node:sqlite');
    const backupDb = new DatabaseSync(dbFile);
    backupDb.exec('DELETE FROM logs; DELETE FROM visitor_log; DELETE FROM webhook_events; DELETE FROM cart_events; DELETE FROM sessions; VACUUM;');
    backupDb.close();
    // 3. Copy uploaded images (product photos, support attachments).
    fs.cpSync(UPLOAD_DIR, path.join(target, 'uploads'), { recursive: true });
    // 4. Manifest with per-part sizes for a clear admin view.
    const dbSizeFinal = fs.statSync(dbFile).size;
    const uploadsSize = dirSize(path.join(target, 'uploads'));
    fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify({
      created_at: utcNow(), db_size: dbSizeFinal, uploads_size: uploadsSize,
      total_size: dbSizeFinal + uploadsSize, version: '1.1.0'
    }, null, 2));
    adminLog(req, 'backup', 'Backup created', { folder: path.basename(target) });
    res.json({ ok: true, folder: path.basename(target), message: 'Backup created in data/backups/' + path.basename(target) });
  } catch (err) {
    log('error', 'backup', 'Backup failed: ' + err.message, {}, clientIp(req), 'admin', req.admin.id);
    res.status(500).json({ error: 'Backup failed: ' + err.message });
  }
}));
router.get('/backup/download/:name', (req, res) => {
  const name = path.basename(String(req.params.name));
  const file = path.join(BACKUP_DIR, name, 'shop.db');
  if (!fs.existsSync(file)) return res.status(404).send('Not found');
  res.download(file, `${name}-shop.db`);
});
router.post('/backup/delete/:name', (req, res) => {
  const name = path.basename(String(req.params.name));
  const target = path.join(BACKUP_DIR, name);
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
  adminLog(req, 'backup', 'Backup deleted', { folder: name });
  res.redirect('/admin/system');
});

module.exports = router;
