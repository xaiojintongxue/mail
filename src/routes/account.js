'use strict';
const express = require('express');
const { db, getSetting, log, hashPassword, verifyPassword } = require('../db');
const { requireUser, parseJson, utcNow, randomRmaNo, setFlash, clientIp } = require('../util');
const { getTracking } = require('../shipping');
const { cancelPendingOrder } = require('../orders');

const router = express.Router();
router.use('/account', requireUser);

router.get('/account', async (req, res) => {
  const orders = db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 5').all(req.user.id);
  const returns = db.prepare('SELECT * FROM returns WHERE user_id=? ORDER BY id DESC LIMIT 5').all(req.user.id);
  const reviews = db.prepare('SELECT r.*,p.name_en,p.name_zh FROM reviews r LEFT JOIN products p ON p.id=r.product_id WHERE r.user_id=? ORDER BY id DESC LIMIT 5').all(req.user.id);
  const totals = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(total_cents),0) s FROM orders WHERE user_id=? AND status IN ('paid','processing','shipped','completed')").get(req.user.id);
  res.render('account/dashboard', { orders, returns, reviews, totals });
});

router.get('/account/profile', (req, res) => {
  res.render('account/profile', { address: parseJson(req.user.address_json, {}) });
});
router.post('/account/profile', (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  const phone = String(req.body.phone || '').trim().slice(0, 40);
  const address = {
    name, phone,
    address: String(req.body.address || '').trim().slice(0, 200),
    city: String(req.body.city || '').trim().slice(0, 80),
    postal: String(req.body.postal || '').trim().slice(0, 20),
    country: String(req.body.country || '').trim().slice(0, 80)
  };
  if (!name) { setFlash(res, 'error', req.t('err_name_required')); return res.redirect('/account/profile'); }
  db.prepare('UPDATE users SET name=?,phone=?,address_json=? WHERE id=?').run(name, phone, JSON.stringify(address), req.user.id);
  log('info', 'account', 'Profile updated', {}, clientIp(req), 'user', req.user.id);
  setFlash(res, 'success', req.t('saved'));
  res.redirect('/account/profile');
});
router.post('/account/password', (req, res) => {
  const current = String(req.body.current_password || '');
  const next = String(req.body.new_password || '');
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  if (!verifyPassword(current, user.password_hash)) {
    setFlash(res, 'error', req.t('err_password_wrong')); return res.redirect('/account/profile');
  }
  if (next.length < 8) {
    setFlash(res, 'error', req.t('err_password_short')); return res.redirect('/account/profile');
  }
  // Store only the one-way hash; passwords are never kept in reversible form.
  db.prepare("UPDATE users SET password_hash=?, password_enc='' WHERE id=?")
    .run(hashPassword(next), req.user.id);
  log('info', 'account', 'Password changed', {}, clientIp(req), 'user', req.user.id);
  setFlash(res, 'success', req.t('saved'));
  res.redirect('/account/profile');
});

router.get('/account/orders', (req, res) => {
  const orders = db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC').all(req.user.id);
  res.render('account/orders', { orders });
});
router.get('/account/order/:no', async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE order_no=? AND user_id=?').get(req.params.no, req.user.id);
  if (!order) return res.status(404).render('404', { pageTitle: req.t('page_not_found') });
  const items = db.prepare('SELECT * FROM order_items WHERE order_id=?').all(order.id);
  const payment = db.prepare('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1').get(order.id);
  const refunds = db.prepare('SELECT * FROM refunds WHERE order_id=? ORDER BY id DESC').all(order.id);
  const returns = db.prepare('SELECT * FROM returns WHERE order_id=? ORDER BY id DESC').all(order.id);
  const tracking = await getTracking(order);
  // A product is "reviewed" if the user has any review for it (regardless of order_id).
  const reviewed = db.prepare('SELECT product_id FROM reviews WHERE user_id=?').all(req.user.id).map(r => r.product_id);
  res.render('account/order', { order, items, payment, refunds, returns, tracking, reviewed });
});
router.post('/account/order/:no/pay', async (req, res) => {
  const order = db.prepare("SELECT * FROM orders WHERE order_no=? AND user_id=? AND status='pending'").get(req.params.no, req.user.id);
  if (!order) { setFlash(res, 'error', req.t('error')); return res.redirect('/account/orders'); }
  const { createCheckout, markPaid } = require('../payments');
  const items = db.prepare('SELECT * FROM order_items WHERE order_id=?').all(order.id).map(i => ({ product: { ...i, flash_active: 0, flash_price_cents: 0 }, qty: i.qty }));
  let result;
  try {
    // Keep the original payment channel on retry: switching providers would
    // overwrite the stored intent_id and break capture/callback matching for
    // the first gateway (e.g. a PayPal order the customer already approved).
    const currentPayment = db.prepare('SELECT provider FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1').get(order.id);
    const retryMethod = currentPayment && currentPayment.provider && currentPayment.provider !== 'demo'
      ? currentPayment.provider : undefined;
    result = await createCheckout(order, items, req, retryMethod);
  } catch (err) {
    log('error', 'payment', 'Retry payment failed: ' + err.message, { order_no: order.order_no }, clientIp(req), 'user', req.user.id);
    setFlash(res, 'error', req.t('payment_unavailable'));
    return res.redirect('/account/order/' + encodeURIComponent(order.order_no));
  }
  if (result.demo) {
    markPaid(order.order_no, 'demo', '', { mode: 'demo' }, { amountCents: order.total_cents, currency: order.currency });
    setFlash(res, 'success', req.t('payment_success'));
    return res.redirect('/account/orders?checkout=1');
  }
  if (result.url) return res.redirect(result.url);
  setFlash(res, 'error', req.t('error'));
  res.redirect('/account/orders');
});

router.post('/account/order/:no/cancel', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE order_no=? AND user_id=?').get(req.params.no, req.user.id);
  const cancelled = order ? cancelPendingOrder(order.id, req.user.id) : null;
  if (!cancelled) {
    setFlash(res, 'error', req.t('error')); return res.redirect('/account/orders');
  }
  // Reserved stock is released inside cancelPendingOrder.
  log('info', 'order', 'Order cancelled by customer', { order_no: order.order_no }, clientIp(req), 'user', req.user.id);
  setFlash(res, 'success', req.t('saved'));
  res.redirect('/account/orders');
});

router.get('/account/returns', (req, res) => {
  const returns = db.prepare(`SELECT r.*,o.order_no FROM returns r JOIN orders o ON o.id=r.order_id WHERE r.user_id=? ORDER BY r.id DESC`).all(req.user.id);
  const returnableItems = db.prepare(`SELECT oi.id,oi.name_en,oi.name_zh,oi.qty,o.order_no,o.created_at,o.status
    FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE o.user_id=? AND o.status IN ('paid','processing','shipped','completed')
    ORDER BY o.id DESC,oi.id DESC LIMIT 40`).all(req.user.id)
    .map(i => ({ ...i, age_days: Math.floor((Date.now() - new Date(i.created_at).getTime()) / 86400000) }));
  res.render('account/returns', { returns, returnableItems });
});
router.post('/account/return', (req, res) => {
  const raw = req.body.item_id || req.body.items;
  const ids = (Array.isArray(raw) ? raw : [raw]).map(Number).filter(Boolean).slice(0, 1);
  const reason = String(req.body.reason || '').trim().slice(0, 1000);
  if (!ids.length) { setFlash(res, 'error', req.t('err_return_item')); return res.redirect('/account/returns'); }
  if (!reason) { setFlash(res, 'error', req.t('err_return_reason')); return res.redirect('/account/returns'); }
  const item = db.prepare(`SELECT oi.*,o.created_at,o.status AS order_status,o.order_no FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE oi.id=? AND o.user_id=? AND o.status IN ('shipped','completed','paid','processing')`).get(ids[0], req.user.id);
  if (!item) { setFlash(res, 'error', req.t('error')); return res.redirect('/account/returns'); }
  const ageDays = (Date.now() - new Date(item.created_at).getTime()) / 86400000;
  if (ageDays > 30) { setFlash(res, 'error', req.t('all_returns_expired')); return res.redirect('/account/returns'); }
  // Prevent duplicate return requests for the same order item while one is still open.
  const duplicate = db.prepare(`SELECT id FROM returns WHERE user_id=? AND order_id=?
    AND status NOT IN ('rejected','closed') AND items_json LIKE ?`)
    .get(req.user.id, item.order_id, '%"id":' + item.id + ',%');
  if (duplicate) { setFlash(res, 'error', req.t('return_already_exists')); return res.redirect('/account/returns'); }
  const items = [{ id: item.id, product_id: item.product_id, name_en: item.name_en, name_zh: item.name_zh, qty: item.qty }];
  const rma = randomRmaNo();
  db.prepare('INSERT INTO returns (rma_no,order_id,user_id,items_json,reason,status,created_at,updated_at) VALUES (?,?,?,?,?,\'pending\',?,?)')
    .run(rma, item.order_id, req.user.id, JSON.stringify(items), reason, utcNow(), utcNow());
  log('info', 'return', 'Return requested', { rma, order_no: item.order_no }, clientIp(req), 'user', req.user.id);
  setFlash(res, 'success', req.t('return_created'));
  res.redirect('/account/returns');
});
router.get('/account/return/:no', (req, res) => {
  const r = db.prepare('SELECT * FROM returns WHERE rma_no=? AND user_id=?').get(req.params.no, req.user.id);
  if (!r) return res.status(404).render('404', { pageTitle: req.t('page_not_found') });
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(r.order_id);
  const payment = db.prepare('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1').get(r.order_id);
  const refunds = db.prepare('SELECT * FROM refunds WHERE order_id=? ORDER BY id DESC').all(r.order_id);
  res.render('account/return', { r: { ...r, order_no: order.order_no }, items: parseJson(r.items_json, []), order, payment, refunds });
});

router.get('/account/reviews', (req, res) => {
  const reviews = db.prepare('SELECT r.*,p.name_en,p.name_zh FROM reviews r LEFT JOIN products p ON p.id=r.product_id WHERE r.user_id=? ORDER BY id DESC').all(req.user.id);
  res.render('account/reviews', { reviews });
});
module.exports = router;
