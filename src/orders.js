'use strict';
const { db } = require('./db');
const { utcNow } = require('./util');

function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

function effectivePrice(product, at = utcNow()) {
  const flashActive = product.flash_active === 1 && product.flash_price_cents > 0 &&
    (!product.flash_start || product.flash_start <= at) &&
    (!product.flash_end || product.flash_end >= at);
  return flashActive ? product.flash_price_cents : product.price_cents;
}

function itemQuantities(orderId) {
  const quantities = new Map();
  for (const item of db.prepare('SELECT product_id,qty FROM order_items WHERE order_id=?').all(orderId)) {
    quantities.set(item.product_id, (quantities.get(item.product_id) || 0) + item.qty);
  }
  return quantities;
}

// Reserve stock inside the same transaction that creates or pays an order.
function reserveStock(orderId) {
  const order = db.prepare('SELECT id,status,stock_reserved FROM orders WHERE id=?').get(orderId);
  if (!order) throw new Error('Order not found');
  if (order.stock_reserved) return;
  for (const [productId, qty] of itemQuantities(orderId)) {
    const result = db.prepare('UPDATE products SET stock=stock-?,updated_at=? WHERE id=? AND stock>=?')
      .run(qty, utcNow(), productId, qty);
    if (result.changes !== 1) {
      const error = new Error('Insufficient stock');
      error.code = 'INSUFFICIENT_STOCK';
      error.productId = productId;
      throw error;
    }
  }
  db.prepare('UPDATE orders SET stock_reserved=1 WHERE id=?').run(orderId);
}

function releaseStock(orderId) {
  const order = db.prepare('SELECT id,stock_reserved FROM orders WHERE id=?').get(orderId);
  if (!order?.stock_reserved) return;
  for (const [productId, qty] of itemQuantities(orderId)) {
    db.prepare('UPDATE products SET stock=stock+?,updated_at=? WHERE id=?').run(qty, utcNow(), productId);
  }
  db.prepare('UPDATE orders SET stock_reserved=0 WHERE id=?').run(orderId);
}

function cancelPendingOrder(orderId, userId = null) {
  return transaction(() => {
    const order = userId === null
      ? db.prepare('SELECT * FROM orders WHERE id=?').get(orderId)
      : db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(orderId, userId);
    if (!order || order.status !== 'pending') return null;
    db.prepare("UPDATE orders SET status='cancelled',cancelled_at=? WHERE id=? AND status='pending'")
      .run(utcNow(), orderId);
    releaseStock(orderId);
    return { ...order, status: 'cancelled' };
  });
}

// Cancel pending orders older than `hours` and release their reserved stock, so
// an abandoned checkout can never hold inventory forever.
function cancelExpiredPendingOrders(hours) {
  const cutoff = new Date(Date.now() - hours * 3600000).toISOString();
  const stale = db.prepare("SELECT id FROM orders WHERE status='pending' AND created_at < ?").all(cutoff);
  let cancelled = 0;
  for (const o of stale) {
    if (cancelPendingOrder(o.id)) cancelled++;
  }
  return cancelled;
}

function refundedTotal(paymentId) {
  return db.prepare("SELECT COALESCE(SUM(amount_cents),0) n FROM refunds WHERE payment_id=? AND status='refunded'")
    .get(paymentId).n;
}

function updateOrderAfterRefund(orderId, payment) {
  const total = refundedTotal(payment.id);
  if (total >= payment.amount_cents) {
    db.prepare("UPDATE orders SET status='refunded' WHERE id=?").run(orderId);
  }
  return total;
}

module.exports = {
  transaction, effectivePrice, reserveStock, releaseStock, cancelPendingOrder,
  cancelExpiredPendingOrders, refundedTotal, updateOrderAfterRefund
};
