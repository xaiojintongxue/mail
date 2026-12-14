'use strict';
const express = require('express');
const multer = require('multer');
const path = require('node:path');
const { db, getSetting, setSetting, log, touchStat, touchCategory, touchProductView, trackCartEvent, UPLOAD_DIR } = require('../db');
const { requireUser, asyncRoute, parseJson, utcNow, randomOrderNo, setFlash, clientIp } = require('../util');
const { t, getLang, LANGUAGES, localizedSetting } = require('../i18n');
const { createCheckout, paypalCapture, markPaid } = require('../payments');
const { transaction, effectivePrice, reserveStock } = require('../orders');
const { sendSupportMail } = require('../mail');

const router = express.Router();
const supportUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
      const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[file.mimetype] || '';
      cb(null, 'support-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + ext);
    }
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => /^image\/(jpeg|png|webp|gif)$/.test(file.mimetype) ? cb(null, true) : cb(new Error('Only images are allowed'))
});
const nameOf = (row, lang) => lang === 'zh' ? (row.name_zh || row.name_en) : row.name_en;
const descOf = (row, lang) => lang === 'zh' ? (row.desc_zh || row.desc_en) : row.desc_en;
function activeAnnouncement() {
  const now = utcNow();
  return db.prepare(`SELECT * FROM announcements WHERE active=1 AND (start_at IS NULL OR start_at<=?) AND (end_at IS NULL OR end_at>=?) ORDER BY id DESC LIMIT 1`).get(now, now);
}
function flashProducts() {
  const now = utcNow();
  return db.prepare(`SELECT p.* FROM products p WHERE p.status='active' AND p.flash_active=1 AND p.flash_price_cents>0
    AND (p.flash_start IS NULL OR p.flash_start<=?) AND (p.flash_end IS NULL OR p.flash_end>=?)
    ORDER BY p.id DESC LIMIT 8`).all(now, now);
}
function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}
function seasonalMessage(lang) {
  const now = new Date();
  const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1, d = now.getUTCDate();
  const easter = easterSunday(y);
  const holidays = [
    { m: 1, d: 1, en: 'Happy New Year! Wishing you a bright year ahead.', zh: '新年快乐！愿新的一年明亮而顺畅。' },
    { m: 2, d: 14, en: 'Happy Valentine’s Day — a little gift for someone special.', zh: '情人节快乐——给特别的人一份小心意。' },
    { m: easter.month, d: easter.day, en: 'Happy Easter! Spring is officially here.', zh: '复活节快乐！春天正式到来。' },
    { m: 5, d: 1, en: 'Happy Labour Day — enjoy a well-earned break.', zh: '劳动节快乐——好好享受假期。' },
    { m: 10, d: 3, en: 'German Unity Day — celebrating togetherness across Europe.', zh: '德国统一日——庆祝欧洲的团结与相聚。' },
    { m: 11, d: 1, en: 'Happy All Saints’ Day — a moment to remember and reflect.', zh: '诸圣节快乐——留一点时间怀念与思考。' },
    { m: 12, d: 24, en: 'Christmas Eve — warm wishes from our home to yours.', zh: '平安夜——从我们家向您送上温暖祝福。' },
    { m: 12, d: 25, en: 'Merry Christmas! May your day be cosy and bright.', zh: '圣诞快乐！愿您的日子温暖明亮。' },
    { m: 12, d: 26, en: 'Boxing Day — enjoy the quiet after the celebration.', zh: '节礼日——享受欢庆后的宁静。' },
    { m: 12, d: 31, en: 'Happy New Year’s Eve — thank you for a wonderful year.', zh: '跨年夜快乐——感谢您陪伴我们走过美好一年。' }
  ];
  const hit = holidays.find(h => h.m === m && h.d === d);
  if (hit) return { kind: 'holiday', text: lang === 'zh' ? hit.zh : hit.en };
  return {
    kind: 'story',
    text: lang === 'zh'
      ? '我们的故事：从一张旧木桌和一台缝纫机开始，我们坚持挑选耐用、舒适、经得起日常使用的好物。每一步都由小团队亲自完成，只为让普通日子更有质感。'
      : 'Our story: It began with an old wooden table and a sewing machine. We still choose only durable, comfortable things made for everyday life — every step handled by a small team who care about the details.'
  };
}
function seo(req, pageTitle, description, image = '') {
  const lang = getLang(req);
  return {
    pageTitle: `${pageTitle} | ${localizedSetting('site_name', lang)}`,
    pageDescription: description,
    pageImage: image,
    canonical: getSetting('site_base_url') ? getSetting('site_base_url') + req.originalUrl.split('?')[0] : '',
    lang, langs: LANGUAGES
  };
}

router.get('/', (req, res) => {
  const lang = req.lang;
  const products = db.prepare("SELECT * FROM products WHERE status='active' ORDER BY id DESC LIMIT 8").all();
  const flash = flashProducts();
  const announcement = activeAnnouncement();
  const categories = db.prepare('SELECT * FROM categories WHERE active=1 ORDER BY sort_order').all();
  res.render('home', {
    ...seo(req, t(req, 'nav_home'), localizedSetting('site_tagline', lang)),
    products, flash, announcement, categories, season: seasonalMessage(lang), nameOf, descOf
  });
});

router.get('/shop', (req, res) => {
  const lang = req.lang;
  const page = Math.max(1, Number(req.query.page) || 1);
  const per = 12;
  const conditions = ["status='active'"];
  const params = [];
  if (req.query.category) { conditions.push('category_id IN (SELECT id FROM categories WHERE slug=?)'); params.push(req.query.category); }
  if (req.query.q) { conditions.push('(name_en LIKE ? OR name_zh LIKE ? OR sku LIKE ?)'); const q = `%${req.query.q}%`; params.push(q, q, q); }
  const where = conditions.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) n FROM products WHERE ${where}`).get(...params).n;
  const sortMap = { low: 'price_cents ASC', high: 'price_cents DESC', new: 'id DESC' };
  const order = sortMap[req.query.sort] || 'id DESC';
  const products = db.prepare(`SELECT * FROM products WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, per, (page - 1) * per);
  const categories = db.prepare('SELECT * FROM categories WHERE active=1 ORDER BY sort_order').all();
  res.render('shop', {
    ...seo(req, t(req, 'nav_shop'), t(req, 'browse_all')),
    products, categories, total, page, pages: Math.ceil(total / per) || 1, nameOf, descOf
  });
});

router.get('/product/:slug', (req, res) => {
  const isPreview = req.query.preview === '1' && req.admin;
  const product = db.prepare(isPreview
    ? "SELECT * FROM products WHERE slug=?"
    : "SELECT * FROM products WHERE slug=? AND status='active'").get(req.params.slug);
  if (!product) return res.status(404).render('404', { pageTitle: req.t('page_not_found') });
  if (!isPreview) {
    touchStat('product_views', 1);
    touchProductView(product.id);
    db.prepare('UPDATE products SET views=views+1 WHERE id=?').run(product.id);
  }
  const reviews = db.prepare("SELECT r.*,u.name FROM reviews r LEFT JOIN users u ON u.id=r.user_id WHERE r.product_id=? AND r.status='visible' ORDER BY r.id DESC LIMIT 20").all(product.id);
  const related = db.prepare("SELECT * FROM products WHERE status='active' AND category_id=? AND id<>? ORDER BY id DESC LIMIT 4").all(product.category_id, product.id);
  const avgRating = reviews.length ? (reviews.reduce((a, r) => a + r.rating, 0) / reviews.length).toFixed(1) : '';
  const images = parseJson(product.images_json, []);
  // Check if user can review (completed order + not already reviewed)
  let canReview = false;
  if (req.user) {
    const purchased = db.prepare("SELECT COUNT(*) n FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.product_id=? AND o.user_id=? AND o.status='completed'")
      .get(product.id, req.user.id).n;
    const alreadyReviewed = db.prepare('SELECT id FROM reviews WHERE product_id=? AND user_id=?').get(product.id, req.user.id);
    canReview = !!purchased && !alreadyReviewed;
  }
  res.render('product', {
    ...seo(req, nameOf(product, req.lang), descOf(product, req.lang).slice(0, 160), images[0]),
    product, reviews, related, avgRating, images, nameOf, descOf, isPreview, canReview
  });
});

router.post('/api/reviews/:id', requireUser, asyncRoute(async (req, res) => {
  const productId = Number(req.params.id);
  const ratingRaw = Number(req.body.rating);
  const body = String(req.body.body || '').trim().slice(0, 2000);
  const title = String(req.body.title || '').trim().slice(0, 120);
  if (!Number.isInteger(ratingRaw) || ratingRaw < 1 || ratingRaw > 5 || !body || !title) return res.status(400).json({ error: req.t('err_review_fields') });
  const rating = ratingRaw;
  // Only allow review after order is completed
  const purchasedOrder = db.prepare("SELECT o.id FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.product_id=? AND o.user_id=? AND o.status='completed' ORDER BY o.id DESC LIMIT 1")
    .get(productId, req.user.id);
  if (!purchasedOrder) return res.status(400).json({ error: req.t('review_not_eligible') });
  // One review per product per user
  const existing = db.prepare('SELECT id FROM reviews WHERE product_id=? AND user_id=?').get(productId, req.user.id);
  if (existing) return res.status(400).json({ error: req.t('review_already_exists') });
  // Record the actual order this review belongs to (fallback 0 for legacy rows).
  db.prepare('INSERT INTO reviews (product_id,user_id,rating,title,body,order_id,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(productId, req.user.id, rating, title, body, purchasedOrder.id, utcNow());
  log('info', 'review', 'Review submitted', { product_id: productId, rating }, clientIp(req), 'user', req.user.id);
  setFlash(res, 'success', req.t('review_created') + ' ' + req.t('review_pending_note'));
  res.json({ ok: true });
}));

router.get('/cart', (req, res) => {
  const { enabledPaymentMethods } = require('../payments');
  res.render('cart', { ...seo(req, req.t('cart_title'), req.t('cart_title')), payMethods: enabledPaymentMethods() });
});

router.get('/upgrade', (req, res) => {
  res.render('upgrade', seo(req, req.t('upgrade_title'), req.t('upgrade_desc')));
});

router.post('/checkout', requireUser, asyncRoute(async (req, res) => {
  const rawItems = Array.isArray(req.body.items) ? req.body.items : parseJson(req.body.items, []);
  if (!rawItems.length) { setFlash(res, 'error', req.t('err_cart_empty')); return res.redirect('/cart'); }
  const items = [];
  for (const raw of rawItems) {
    const product = db.prepare("SELECT * FROM products WHERE id=? AND status='active'").get(Number(raw.id));
    const qty = Math.min(99, Math.max(1, Number(raw.qty) || 1));
    if (!product) { setFlash(res, 'error', req.t('item_unavailable')); return res.redirect('/cart'); }
    if (product.stock < qty) { setFlash(res, 'error', req.t('stock_short')); return res.redirect('/cart'); }
    items.push({ product, qty });
  }
  const subtotal = items.reduce((a, i) => a + effectivePrice(i.product) * i.qty, 0);
  const threshold = Number(getSetting('free_shipping_threshold_cents')) || 8000;
  const shipping = subtotal >= threshold ? 0 : Number(getSetting('shipping_flat_cents')) || 490;
  const address = {
    name: String(req.body.name || req.user.name || '').trim(),
    address: String(req.body.address || '').trim(),
    city: String(req.body.city || '').trim(),
    postal: String(req.body.postal || '').trim(),
    country: String(req.body.country || '').trim(),
    phone: String(req.body.phone || req.user.phone || '').trim()
  };
  if (!address.name) { setFlash(res, 'error', req.t('err_name_required')); return res.redirect('/cart'); }
  if (!address.address) { setFlash(res, 'error', req.t('err_address_required')); return res.redirect('/cart'); }
  if (!address.city) { setFlash(res, 'error', req.t('err_city_required')); return res.redirect('/cart'); }
  if (!address.postal) { setFlash(res, 'error', req.t('err_postal_required')); return res.redirect('/cart'); }
  if (!address.country) { setFlash(res, 'error', req.t('err_country_required')); return res.redirect('/cart'); }
  const orderNo = randomOrderNo();
  const note = String(req.body.note || '').slice(0, 1000);
  let orderId;
  try {
    orderId = transaction(() => {
      const info = db.prepare(`INSERT INTO orders (order_no,user_id,email,status,subtotal_cents,shipping_cents,total_cents,currency,
        shipping_name,shipping_address,shipping_city,shipping_postal,shipping_country,shipping_phone,note,created_at)
        VALUES (?,?,?,'pending',?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(orderNo, req.user.id, req.user.email, subtotal, shipping, subtotal + shipping, getSetting('currency') || 'EUR',
          address.name, address.address, address.city, address.postal, address.country, address.phone, note, utcNow());
      const id = Number(info.lastInsertRowid);
      const insertItem = db.prepare('INSERT INTO order_items (order_id,product_id,name_en,name_zh,price_cents,qty,image) VALUES (?,?,?,?,?,?,?)');
      for (const i of items) {
        const image = parseJson(i.product.images_json, [])[0] || '';
        insertItem.run(id, i.product.id, i.product.name_en, i.product.name_zh, effectivePrice(i.product), i.qty, image);
      }
      const chosenMethod = String(req.body.method || '').trim();
      const initProvider = chosenMethod || getSetting('payment_provider') || 'stripe';
      const payInfo = db.prepare("INSERT INTO payments (order_id,provider,intent_id,amount_cents,currency,status,mode,created_at,updated_at) VALUES (?,?,'',?,?,'created','',?,?)")
        .run(id, initProvider, subtotal + shipping, getSetting('currency'), utcNow(), utcNow());
      db.prepare('UPDATE orders SET payment_id=? WHERE id=?').run(Number(payInfo.lastInsertRowid), id);
      // Reserve stock atomically; any shortage rolls the whole order back.
      reserveStock(id);
      return id;
    });
  } catch (err) {
    if (err.code === 'INSUFFICIENT_STOCK') {
      setFlash(res, 'error', req.t('stock_short'));
      return res.redirect('/cart');
    }
    throw err;
  }
  touchStat('orders', 1);
  const itemCats = items.map(i => i.product.category_id).filter(Boolean);
  if (itemCats[0]) {
    const cat = db.prepare('SELECT name_en FROM categories WHERE id=?').get(itemCats[0]);
    if (cat) touchCategory(cat.name_en);
  }
  log('info', 'order', 'Order created', { order_no: orderNo, total_cents: subtotal + shipping }, clientIp(req), 'user', req.user.id);
  if (String(req.body.pay_now) === '1') {
    try {
      const order = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
      const method = String(req.body.method || '').trim();
      const result = await createCheckout(order, items, req, method || undefined);
      if (result.demo) {
        markPaid(orderNo, 'demo', '', { mode: 'demo' }, { amountCents: subtotal + shipping, currency: getSetting('currency') || 'EUR' });
        setFlash(res, 'success', req.t('payment_success'));
        return res.redirect('/account/orders?checkout=1');
      }
      if (result.url) return res.redirect(result.url);
    } catch (err) {
      // Payment gateway is unavailable — keep the order as pending and tell the
      // customer clearly, so they can retry later instead of hitting a 500 page.
      log('error', 'payment', 'Checkout degraded, order kept pending: ' + err.message, { order_no: orderNo }, clientIp(req), 'user', req.user.id);
      setFlash(res, 'error', req.t('payment_unavailable'));
      return res.redirect('/account/order/' + encodeURIComponent(orderNo) + '?checkout=1');
    }
  }
  setFlash(res, 'success', req.t('order_created'));
  res.redirect('/account/orders?checkout=1');
}));

router.get('/checkout/success', asyncRoute(async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE order_no=?').get(req.query.order || '');
  if (!order) return res.redirect('/account/orders');
  if (order.status === 'pending' && db.prepare('SELECT provider FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1').get(order.id)?.provider === 'paypal') {
    try { await paypalCapture(order); } catch (err) { log('error', 'payment', 'Capture failed: ' + err.message, { order_id: order.id }); }
  }
  // Re-read the order: the capture above (or a webhook that already arrived)
  // may have settled it. Only claim success when the order is actually paid;
  // a still-pending order means the provider callback has not landed yet, so
  // tell the customer it is being confirmed instead of a false "paid" message.
  const current = db.prepare('SELECT status FROM orders WHERE id=?').get(order.id);
  if (current && current.status === 'cancelled') {
    setFlash(res, 'error', req.t('payment_cancel'));
  } else if (current && current.status !== 'pending') {
    setFlash(res, 'success', req.t('payment_success'));
  } else {
    setFlash(res, 'info', req.t('payment_confirming'));
  }
  res.redirect('/account/orders?checkout=1');
}));
router.get('/checkout/paypal-capture', asyncRoute(async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE order_no=?').get(req.query.order || '');
  if (order && order.status === 'pending') {
    try { await paypalCapture(order); setFlash(res, 'success', req.t('payment_success')); }
    catch (err) { setFlash(res, 'error', err.message); }
  }
  res.redirect(order ? '/account/order/' + encodeURIComponent(order.order_no) + '?checkout=1' : '/account/orders');
}));
router.get('/checkout/cancel', (req, res) => {
  setFlash(res, 'error', req.t('payment_cancel'));
  res.redirect('/cart');
});

router.get('/api/tracking/:orderNo', requireUser, asyncRoute(async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE order_no=? AND user_id=?').get(req.params.orderNo, req.user.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const { getTracking } = require('../shipping');
  res.json(await getTracking(order));
}));

router.get('/api/config', (req, res) => {
  const { enabledPaymentMethods } = require('../payments');
  res.json({
    shipping_flat_cents: Number(getSetting('shipping_flat_cents')) || 490,
    free_shipping_threshold_cents: Number(getSetting('free_shipping_threshold_cents')) || 8000,
    currency: getSetting('currency') || 'EUR',
    payment_provider: getSetting('payment_provider'),
    payment_methods: enabledPaymentMethods(),
    user_id: req.user ? req.user.id : 0
  });
});

router.get('/api/products', (req, res) => {
  const rows = db.prepare("SELECT id,slug,name_en,name_zh,price_cents,flash_price_cents,flash_active,flash_start,flash_end,stock,images_json FROM products WHERE status='active' ORDER BY id DESC LIMIT 200").all();
  res.json(rows.map(p => ({ ...p, images: parseJson(p.images_json, []) })));
});

router.post('/api/cart-event', (req, res) => {
  const type = ['add', 'remove', 'checkout', 'abandon'].includes(req.body.type) ? req.body.type : 'add';
  trackCartEvent(req.user ? req.user.id : 0, type);
  res.json({ ok: true });
});

router.post('/api/support', supportUpload.single('image'), asyncRoute(async (req, res) => {
  const message = String(req.body.message || '').trim().slice(0, 4000);
  const email = String(req.body.email || (req.user ? req.user.email : '') || '').trim().toLowerCase();
  if (!message) return res.status(400).json({ error: req.t('err_support_message') });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: req.t('err_support_email') });
  const imagePath = req.file ? '/uploads/' + path.basename(req.file.filename) : '';
  const userId = req.user ? req.user.id : 0;
  const info = db.prepare('INSERT INTO support_tickets (user_id,email,message,image,status,created_at) VALUES (?,?,?,?,\'open\',?)')
    .run(userId, email, message, imagePath, utcNow());
  let emailSent = false;
  try {
    await sendSupportMail({ email, message, imagePath: req.file ? req.file.path : '' });
    emailSent = true;
  } catch (err) {
    log('warn', 'support', 'Support email not sent: ' + err.message, { ticket_id: Number(info.lastInsertRowid) }, clientIp(req), 'user', userId);
  }
  log('info', 'support', 'Support ticket submitted', { ticket_id: Number(info.lastInsertRowid), emailSent }, clientIp(req), 'user', userId);
  res.json({ ok: true, emailSent });
}));

module.exports = router;
