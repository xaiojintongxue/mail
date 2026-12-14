'use strict';
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const catalog = require('./catalog');

const DATA_DIR = process.env.NORTHSTAR_DATA_DIR ? path.resolve(process.env.NORTHSTAR_DATA_DIR) : path.join(__dirname, '..', 'data');
const UPLOAD_DIR = process.env.NORTHSTAR_UPLOAD_DIR ? path.resolve(process.env.NORTHSTAR_UPLOAD_DIR) : path.join(__dirname, '..', 'public', 'uploads');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'shop.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'Administrator',
  role TEXT NOT NULL DEFAULT 'admin',
  active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  password_enc TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',
  last_login_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  name_en TEXT NOT NULL,
  name_zh TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
  name_en TEXT NOT NULL,
  name_zh TEXT NOT NULL,
  desc_en TEXT NOT NULL DEFAULT '',
  desc_zh TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL,
  compare_at_cents INTEGER NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0,
  category_id INTEGER,
  images_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  flash_active INTEGER NOT NULL DEFAULT 0,
  flash_price_cents INTEGER NOT NULL DEFAULT 0,
  flash_start TEXT,
  flash_end TEXT,
  weight_g INTEGER NOT NULL DEFAULT 500,
  views INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_status ON products(status);
CREATE INDEX IF NOT EXISTS idx_products_flash ON products(flash_active);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT UNIQUE NOT NULL,
  user_id INTEGER,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  payment_id INTEGER,
  subtotal_cents INTEGER NOT NULL,
  shipping_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  shipping_name TEXT NOT NULL DEFAULT '',
  shipping_address TEXT NOT NULL DEFAULT '',
  shipping_city TEXT NOT NULL DEFAULT '',
  shipping_postal TEXT NOT NULL DEFAULT '',
  shipping_country TEXT NOT NULL DEFAULT '',
  shipping_phone TEXT NOT NULL DEFAULT '',
  tracking_no TEXT NOT NULL DEFAULT '',
  carrier TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  paid_at TEXT,
  shipped_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  name_en TEXT NOT NULL,
  name_zh TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  image TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  intent_id TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  status TEXT NOT NULL DEFAULT 'created',
  mode TEXT NOT NULL DEFAULT 'test',
  raw_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE TABLE IF NOT EXISTS refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL,
  order_id INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  provider_ref TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rma_no TEXT UNIQUE NOT NULL,
  order_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  items_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  admin_note TEXT NOT NULL DEFAULT '',
  carrier TEXT NOT NULL DEFAULT '',
  tracking_no TEXT NOT NULL DEFAULT '',
  resolution TEXT NOT NULL DEFAULT 'refund',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_returns_order ON returns(order_id);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  order_id INTEGER NOT NULL DEFAULT 0,
  rating INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'visible',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id);
CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title_en TEXT NOT NULL,
  title_zh TEXT NOT NULL,
  body_en TEXT NOT NULL DEFAULT '',
  body_zh TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  start_at TEXT,
  end_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  ip TEXT NOT NULL DEFAULT '',
  actor_type TEXT NOT NULL DEFAULT '',
  actor_id INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_created ON logs(created_at);
CREATE TABLE IF NOT EXISTS daily_stats (
  stat_date TEXT PRIMARY KEY,
  visits INTEGER NOT NULL DEFAULT 0,
  product_views INTEGER NOT NULL DEFAULT 0,
  orders INTEGER NOT NULL DEFAULT 0,
  revenue_cents INTEGER NOT NULL DEFAULT 0,
  category_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS tracking_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  event_time TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tracking_order ON tracking_events(order_id);
CREATE TABLE IF NOT EXISTS webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(provider, event_id)
);
CREATE TABLE IF NOT EXISTS hourly_stats (
  hour_key TEXT PRIMARY KEY,
  visits INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS product_daily_stats (
  stat_date TEXT NOT NULL,
  product_id INTEGER NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (stat_date, product_id)
);
CREATE TABLE IF NOT EXISTS product_hourly_stats (
  hour_key TEXT NOT NULL,
  product_id INTEGER NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour_key, product_id)
);
CREATE TABLE IF NOT EXISTS support_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  email TEXT NOT NULL,
  message TEXT NOT NULL,
  image TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cart_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL DEFAULT 0,
  event_type TEXT NOT NULL DEFAULT 'add',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS visitor_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL DEFAULT '',
  user_id INTEGER NOT NULL DEFAULT 0,
  country TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  visited_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS password_resets (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`);

function ensureColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
ensureColumn('admins', 'permissions_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('users', 'signup_ip', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'signup_country', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'signup_device', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'last_ip', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'country', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'device_info', "TEXT NOT NULL DEFAULT ''");
ensureColumn('categories', 'description_en', "TEXT NOT NULL DEFAULT ''");
ensureColumn('categories', 'description_zh', "TEXT NOT NULL DEFAULT ''");
ensureColumn('orders', 'stock_reserved', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('returns', 'stock_restored_at', 'TEXT');
ensureColumn('refunds', 'return_id', 'INTEGER');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_refunds_return ON refunds(return_id) WHERE return_id IS NOT NULL');
// Passwords must never be reversible or visible to administrators. Remove legacy encrypted copies.
db.prepare("UPDATE users SET password_enc='' WHERE password_enc<>''").run();

const defaultSettings = {
  site_base_url: process.env.SITE_BASE_URL || '',
  site_name_en: 'Northstar Supply',
  site_name_zh: '北极星优选',
  site_name_nl: 'Northstar Supply',
  site_name_de: 'Northstar Supply',
  site_name_fr: 'Northstar Supply',
  site_tagline_en: 'Everyday essentials, thoughtfully made.',
  site_tagline_zh: '用心制造的日常好物。',
  site_tagline_nl: 'Essentials voor elke dag, met zorg gemaakt.',
  site_tagline_de: 'Essentials für jeden Tag, mit Sorgfalt gemacht.',
  site_tagline_fr: 'L’essentiel au quotidien, fait avec soin.',
  currency: 'EUR',
  inactivity_period: '1y',
  login_notice_en: 'Accounts inactive for 1 year are deleted automatically.',
  login_notice_zh: '连续 1 年未登录的账号将被自动删除。',
  admin_email_en: 'support@northstarsupply.example',
  admin_email_zh: 'support@northstarsupply.example',
  shipping_flat_cents: '490',
  free_shipping_threshold_cents: '8000',
  payment_provider: 'stripe',
  pay_stripe_enabled: '1',
  pay_paypal_enabled: '0',
  pay_worldfirst_enabled: '0',
  pay_waffopancake_enabled: '0',
  demo_payment_enabled: '1',
  stripe_mode: 'test',
  stripe_secret_key: '',
  stripe_webhook_secret: '',
  paypal_mode: 'sandbox',
  paypal_client_id: '',
  paypal_client_secret: '',
  google_client_id: '',
  google_client_secret: '',
  worldfirst_payment_url: '',
  worldfirst_secret_key: '',
  waffopancake_payment_url: '',
  waffopancake_token: '',
  pay_alipay_enabled: '0',
  pay_alipay_url: '',
  pay_alipay_key: '',
  pay_wechat_enabled: '0',
  pay_wechat_url: '',
  pay_wechat_key: '',
  pay_card_enabled: '0',
  pay_card_url: '',
  pay_card_key: '',
  tracking_provider: 'none',
  tracking_api_key: '',
  anti_bot_enabled: '1',
  anti_bot_rpm: '90',
  analytics_widgets: 'visits,orders,revenue,categories,topproducts,productviews',
  smtp_host: '',
  smtp_port: '587',
  smtp_secure: '0',
  smtp_user: '',
  smtp_password: '',
  smtp_from: '',
  alert_email: '',
  monitor_enabled: '1',
  monitor_cpu_threshold: '85',
  monitor_mem_threshold: '90',
  monitor_disk_threshold: '92',
  translation_enabled: '1',
  session_secret: crypto.randomBytes(32).toString('hex'),
  encryption_key: crypto.randomBytes(32).toString('hex')
};
const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
for (const [k, v] of Object.entries(defaultSettings)) insertSetting.run(k, v);

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}
function getAllSettings() {
  return Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value]));
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$8$1$${salt}$${hash.toString('hex')}`;
}
function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function verifyPassword(password, stored) {
  const value = String(stored || '');
  if (value.startsWith('scrypt$')) {
    try {
      const [, n, r, p, salt, expected] = value.split('$');
      const actual = crypto.scryptSync(String(password), salt, 64, {
        N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024
      }).toString('hex');
      return safeEqual(actual, expected);
    } catch { return false; }
  }
  // Backward compatibility with the original salted SHA-256 format.
  if (!value.includes(':')) return false;
  const salt = value.split(':')[0];
  const legacy = salt + ':' + crypto.createHash('sha256').update(salt + String(password)).digest('hex');
  return safeEqual(legacy, value);
}
function passwordNeedsRehash(stored) { return !String(stored || '').startsWith('scrypt$'); }

function log(level, category, message, meta = {}, ip = '', actorType = '', actorId = 0) {
  try {
    db.prepare('INSERT INTO logs (level,category,message,meta_json,ip,actor_type,actor_id,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(level, category, message, JSON.stringify(meta || {}), ip, actorType, actorId, new Date().toISOString());
  } catch (e) { console.error('log failed', e.message); }
}

// ── Log retention ──
// Keep activity logs bounded: drop entries older than 1 year, and if the
// remaining data still exceeds ~100 MB (estimated from the variable-length
// columns), evict the oldest rows until it is back under the cap. Deleted
// space is reused by SQLite, so no VACUUM is needed for steady-state growth.
const LOG_RETENTION_DAYS = 365;
const LOG_MAX_BYTES = 100 * 1024 * 1024; // 100 MB
function logSize() {
  return db.prepare("SELECT COALESCE(SUM(LENGTH(message) + LENGTH(meta_json) + LENGTH(ip) + LENGTH(actor_type) + 40), 0) s FROM logs").get().s;
}
function pruneLogs(maxBytes = LOG_MAX_BYTES, retentionDays = LOG_RETENTION_DAYS) {
  try {
    const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();
    const byAge = db.prepare('DELETE FROM logs WHERE created_at < ?').run(cutoff).changes;
    let bySize = 0;
    let size = logSize();
    while (size > maxBytes) {
      const del = db.prepare('DELETE FROM logs WHERE id IN (SELECT id FROM logs ORDER BY id ASC LIMIT 5000)').run();
      if (!del.changes) break;
      bySize += del.changes;
      size = logSize();
    }
    if (byAge || bySize) log('info', 'retention', 'Logs pruned', { by_age: byAge, by_size: bySize, remaining_bytes: size });
    return { byAge, bySize };
  } catch (e) { console.error('pruneLogs failed', e.message); return { byAge: 0, bySize: 0 }; }
}

// ── Password reset tokens ──
function createPasswordResetToken(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 3600000).toISOString(); // 1 hour
  // Invalidate any earlier unused tokens for this user so only the latest works.
  db.prepare('UPDATE password_resets SET used=1 WHERE user_id=?').run(userId);
  db.prepare('INSERT INTO password_resets (token,user_id,expires_at,used,created_at) VALUES (?,?,?,0,?)')
    .run(token, userId, expiresAt, now);
  return token;
}
function verifyPasswordResetToken(token) {
  const row = db.prepare('SELECT * FROM password_resets WHERE token=? AND used=0').get(token);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  return row.user_id;
}
function consumePasswordResetToken(token) {
  db.prepare('UPDATE password_resets SET used=1 WHERE token=?').run(token);
}

function touchStat(field, amount = 1, categoryName = '') {
  const today = new Date().toISOString().slice(0, 10);
  db.prepare(`INSERT INTO daily_stats (stat_date,${field}) VALUES (?,?)
    ON CONFLICT(stat_date) DO UPDATE SET ${field}=${field}+excluded.${field}`).run(today, amount);
  if (field === 'visits') touchHourly('visits', amount);
  if (categoryName) {
    const row = db.prepare('SELECT category_json FROM daily_stats WHERE stat_date=?').get(today);
    let obj = {};
    try { obj = JSON.parse(row.category_json || '{}'); } catch {}
    obj[categoryName] = (obj[categoryName] || 0) + 1;
    db.prepare('UPDATE daily_stats SET category_json=? WHERE stat_date=?').run(JSON.stringify(obj), today);
  }
}

function touchCategory(categoryName) {
  const today = new Date().toISOString().slice(0, 10);
  const row = db.prepare('SELECT category_json FROM daily_stats WHERE stat_date=?').get(today);
  let obj = {};
  try { obj = JSON.parse(row?.category_json || '{}'); } catch {}
  obj[categoryName] = (obj[categoryName] || 0) + 1;
  db.prepare('UPDATE daily_stats SET category_json=? WHERE stat_date=?').run(JSON.stringify(obj), today);
}
function hourKey(date = new Date()) { return date.toISOString().slice(0, 13); }
function touchHourly(field, amount = 1, productId = 0) {
  const key = hourKey();
  if (productId) {
    db.prepare(`INSERT INTO product_hourly_stats (hour_key,product_id,views) VALUES (?,?,?)
      ON CONFLICT(hour_key,product_id) DO UPDATE SET views=views+excluded.views`).run(key, productId, amount);
  } else {
    db.prepare(`INSERT INTO hourly_stats (hour_key,visits) VALUES (?,?)
      ON CONFLICT(hour_key) DO UPDATE SET visits=visits+excluded.visits`).run(key, amount);
  }
}
function touchProductView(productId, categoryName) {
  const today = new Date().toISOString().slice(0, 10);
  db.prepare(`INSERT INTO product_daily_stats (stat_date,product_id,views) VALUES (?,?,1)
    ON CONFLICT(stat_date,product_id) DO UPDATE SET views=views+1`).run(today, productId);
  touchHourly('views', 1, productId);
  if (categoryName) touchCategory(categoryName);
}
function trackCartEvent(userId, eventType) {
  try { db.prepare('INSERT INTO cart_events (user_id,event_type,created_at) VALUES (?,?,?)').run(userId || 0, eventType, new Date().toISOString()); } catch {}
}
function trackVisitor(ip, userId, country, device) {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const exists = db.prepare('SELECT id FROM visitor_log WHERE ip=? AND user_id=? AND substr(visited_at,1,10)=?').get(ip || '', userId || 0, today);
    if (!exists) db.prepare('INSERT INTO visitor_log (ip,user_id,country,device,visited_at) VALUES (?,?,?,?,?)').run(ip || '', userId || 0, country || '', device || '', new Date().toISOString());
    db.prepare(`INSERT INTO daily_stats (stat_date,visits) VALUES (?,1)
      ON CONFLICT(stat_date) DO UPDATE SET visits=visits+1`).run(today);
  } catch {}
}

function seed() {
  const adminCount = db.prepare('SELECT COUNT(*) n FROM admins').get().n;
  if (!adminCount) {
    const password = 'Adm!' + crypto.randomBytes(9).toString('base64url');
    db.prepare('INSERT INTO admins (username,password_hash,display_name,role,created_at) VALUES (?,?,?,?,?)')
      .run('admin', hashPassword(password), 'Admin', 'superadmin', new Date().toISOString());
    fs.writeFileSync(path.join(DATA_DIR, 'admin-initial-password.txt'),
      'Username: admin\nPassword: ' + password + '\nCreated: ' + new Date().toISOString() + '\n', { mode: 0o600 });
  }
  const catCount = db.prepare('SELECT COUNT(*) n FROM categories').get().n;
  if (!catCount) {
    const c = db.prepare('INSERT INTO categories (slug,name_en,name_zh,sort_order) VALUES (?,?,?,?)');
    c.run('home', 'Home & Living', '家居生活', 1);
    c.run('tech', 'Tech & Gadgets', '数码配件', 2);
    c.run('outdoor', 'Outdoor', '户外出行', 3);
  }
  const productCount = db.prepare('SELECT COUNT(*) n FROM products').get().n;
  if (!productCount) {
    const now = new Date().toISOString();
    const p = db.prepare(`INSERT INTO products
      (slug,sku,name_en,name_zh,desc_en,desc_zh,price_cents,stock,category_id,images_json,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,'active',?,?)`);
    for (const item of catalog) {
      p.run(item.slug, item.sku, item.name_en, item.name_zh, item.desc_en, item.desc_zh,
        item.price_cents, item.stock, item.category_id, JSON.stringify([`/uploads/products/${item.slug}.jpg`]), now, now);
    }
  }
}
seed();

module.exports = {
  db, DATA_DIR, UPLOAD_DIR, getSetting, setSetting, getAllSettings,
  hashPassword, verifyPassword, passwordNeedsRehash, log, touchStat, touchCategory,
  touchHourly, touchProductView, hourKey, trackCartEvent, trackVisitor, pruneLogs,
  createPasswordResetToken, verifyPasswordResetToken, consumePasswordResetToken
};
