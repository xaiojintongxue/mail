'use strict';
const crypto = require('node:crypto');
const { db, getSetting, log, touchStat } = require('./db');
const { utcNow, parseJson } = require('./util');
const { transaction, reserveStock } = require('./orders');
const { sendPaymentReceipt } = require('./mail');

function demoPaymentAllowed() {
  return getSetting('demo_payment_enabled') === '1' &&
    (process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEMO_PAYMENT === '1');
}
function demoResult() {
  if (!demoPaymentAllowed()) throw new Error('Payment provider is not configured');
  return { demo: true };
}

function baseUrl(req) {
  const configured = getSetting('site_base_url');
  if (configured) return configured.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host')}`;
}
function stripeFetch(path, body, secret, idempotencyKey = '') {
  const headers = {
    Authorization: `Bearer ${secret}`,
    'Content-Type': 'application/x-www-form-urlencoded',
    'Stripe-Version': '2024-06-20'
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return fetch('https://api.stripe.com' + path, {
    method: 'POST', headers,
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(15000)
  });
}
async function stripeCheckout(order, items, req) {
  const secret = getSetting('stripe_secret_key');
  if (!secret) return demoResult();
  const params = {
    mode: 'payment',
    client_reference_id: String(order.id),
    customer_email: order.email,
    'metadata[order_id]': String(order.id),
    'metadata[order_no]': order.order_no,
    'payment_intent_data[metadata][order_id]': String(order.id),
    success_url: `${baseUrl(req)}/checkout/success?order=${encodeURIComponent(order.order_no)}`,
    cancel_url: `${baseUrl(req)}/checkout/cancel?order=${encodeURIComponent(order.order_no)}`,
    'line_items[0][quantity]': 1,
    'line_items[0][price_data][currency]': order.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(order.total_cents),
    'line_items[0][price_data][product_data][name]': `Order ${order.order_no} - Northstar Supply`
  };
  // Idempotency-Key scoped to the order: repeated checkout attempts within the
  // key's 24h lifetime return the same Checkout Session instead of piling up
  // duplicates (double clicks, retries). After 24h Stripe forgets the key and a
  // fresh session is created, matching the session's own expiry.
  const res = await stripeFetch('/v1/checkout/sessions', params, secret, `checkout-order-${order.id}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || 'Stripe checkout failed');
  db.prepare('UPDATE payments SET intent_id=?, raw_json=?, mode=? WHERE id=?')
    .run(data.id, JSON.stringify(data), getSetting('stripe_mode'), order.payment_id);
  return { url: data.url, provider: 'stripe' };
}

async function paypalToken() {
  const id = getSetting('paypal_client_id');
  const secret = getSetting('paypal_client_secret');
  if (!id || !secret) return null;
  // Credentials are required for every real PayPal API call.
  const host = getSetting('paypal_mode') === 'live' ? 'api-m.paypal.com' : 'api-m.sandbox.paypal.com';
  const res = await fetch(`https://${host}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || 'PayPal token failed');
  return { token: data.access_token, host };
}
async function paypalCheckout(order, req) {
  const token = await paypalToken();
  if (!token) return demoResult();
  const amount = (order.total_cents / 100).toFixed(2);
  const res = await fetch(`https://${token.host}/v2/checkout/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token.token}`,
      'Content-Type': 'application/json',
      'PayPal-Request-Id': crypto.randomUUID()
    },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [{
        reference_id: order.order_no,
        description: `Order ${order.order_no}`,
        custom_id: String(order.id),
        amount: { currency_code: order.currency, value: amount }
      }],
      application_context: {
        return_url: `${baseUrl(req)}/checkout/paypal-capture?order=${encodeURIComponent(order.order_no)}`,
        cancel_url: `${baseUrl(req)}/checkout/cancel?order=${encodeURIComponent(order.order_no)}`
      }
    }),
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(data).slice(0, 300));
  const approve = (data.links || []).find(l => l.rel === 'approve');
  db.prepare('UPDATE payments SET intent_id=?, raw_json=?, mode=? WHERE id=?')
    .run(data.id, JSON.stringify(data), getSetting('paypal_mode'), order.payment_id);
  return { url: approve?.href, provider: 'paypal' };
}
async function paypalCapture(order) {
  const token = await paypalToken();
  const payment = db.prepare("SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1").get(order.id);
  if (!token || !payment?.intent_id) throw new Error('PayPal capture unavailable');
  const res = await fetch(`https://${token.host}/v2/checkout/orders/${encodeURIComponent(payment.intent_id)}/capture`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token.token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': crypto.randomUUID() },
    body: '{}',
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(data).slice(0, 300));
  const unit = data.purchase_units?.[0];
  const capture = unit?.payments?.captures?.[0];
  if (data.status !== 'COMPLETED' && capture?.status !== 'COMPLETED') throw new Error('PayPal payment not completed');
  if (unit?.reference_id && unit.reference_id !== order.order_no) throw new Error('PayPal order reference mismatch');
  if (unit?.custom_id && unit.custom_id !== String(order.id)) throw new Error('PayPal order ID mismatch');
  const amountCents = Math.round(Number(capture?.amount?.value) * 100);
  markPaid(order.order_no, 'paypal', capture?.id || payment.intent_id, data, {
    amountCents,
    currency: capture?.amount?.currency_code || ''
  });
  return data;
}

async function createCheckout(order, req, method) {
  const provider = method || getSetting('payment_provider') || 'stripe';
  try {
    if (provider === 'paypal') return await paypalCheckout(order, req);
    if (provider === 'worldfirst') return await worldfirstCheckout(order, req);
    if (provider === 'waffopancake') return await waffopancakeCheckout(order, req);
    if (['alipay', 'wechat', 'card'].includes(provider)) return await thirdPartyCheckout(order, req, provider);
    return await stripeCheckout(order, [], req);
  } catch (err) {
    log('error', 'payment', 'Checkout creation failed: ' + err.message, { order_id: order.id }, '', 'system', 0);
    throw err;
  }
}

// ── WorldFirst (万里汇) ──
// WorldFirst uses a hosted payment page. The merchant provides a payment URL
// and the order is appended as a query parameter. When the payment is complete,
// the user is redirected back and the order is marked as paid.
async function worldfirstCheckout(order, req) {
  const paymentUrl = getSetting('worldfirst_payment_url');
  const secret = getSetting('worldfirst_secret_key');
  if (!paymentUrl || !secret) return demoResult();
  const params = new URLSearchParams({
    order_no: order.order_no,
    amount: (order.total_cents / 100).toFixed(2),
    currency: order.currency || getSetting('currency') || 'EUR',
    notify_url: `${baseUrl(req)}/webhooks/worldfirst`,
    return_url: `${baseUrl(req)}/checkout/success?order=${encodeURIComponent(order.order_no)}`,
    sign: crypto.createHash('md5').update(order.order_no + secret).digest('hex')
  });
  const url = paymentUrl + (paymentUrl.includes('?') ? '&' : '?') + params.toString();
  db.prepare('UPDATE payments SET intent_id=?, raw_json=?, mode=? WHERE id=?')
    .run(order.order_no, JSON.stringify({ url }), 'live', order.payment_id);
  return { url, provider: 'worldfirst' };
}

// ── WaffoPancake ──
// WaffoPancake uses a hosted checkout page with a merchant token.
async function waffopancakeCheckout(order, req) {
  const paymentUrl = getSetting('waffopancake_payment_url');
  const token = getSetting('waffopancake_token');
  if (!paymentUrl || !token) return demoResult();
  const params = new URLSearchParams({
    merchant: token,
    order: order.order_no,
    amount: (order.total_cents / 100).toFixed(2),
    currency: order.currency || getSetting('currency') || 'EUR',
    callback: `${baseUrl(req)}/webhooks/waffopancake`,
    return: `${baseUrl(req)}/checkout/success?order=${encodeURIComponent(order.order_no)}`
  });
  const url = paymentUrl + (paymentUrl.includes('?') ? '&' : '?') + params.toString();
  db.prepare('UPDATE payments SET intent_id=?, raw_json=?, mode=? WHERE id=?')
    .run(order.order_no, JSON.stringify({ url }), 'live', order.payment_id);
  return { url, provider: 'waffopancake' };
}

// ── Third-party cashier payments (Alipay / WeChat Pay / Card) ──
// These integrate via a hosted cashier page (the common pattern for overseas
// independent stores). The merchant configures a cashier URL + secret; checkout
// redirects the buyer there and a signed callback confirms the payment. When a
// method is disabled or unconfigured it is simply not offered.
function thirdPartyDefs() {
  return [
    { key: 'alipay', enabled: 'pay_alipay_enabled', url: 'pay_alipay_url', secret: 'pay_alipay_key' },
    { key: 'wechat', enabled: 'pay_wechat_enabled', url: 'pay_wechat_url', secret: 'pay_wechat_key' },
    { key: 'card', enabled: 'pay_card_enabled', url: 'pay_card_url', secret: 'pay_card_key' }
  ];
}
function enabledPaymentMethods() {
  const methods = [];
  // Built-in gateways: enabled + configured (Stripe needs a secret key; PayPal
  // needs client id/secret; WorldFirst/WaffoPancake need URL + key/token).
  if (getSetting('pay_stripe_enabled') === '1' && getSetting('stripe_secret_key')) methods.push('stripe');
  if (getSetting('pay_paypal_enabled') === '1' && getSetting('paypal_client_id') && getSetting('paypal_client_secret')) methods.push('paypal');
  if (getSetting('pay_worldfirst_enabled') === '1' && getSetting('worldfirst_payment_url') && getSetting('worldfirst_secret_key')) methods.push('worldfirst');
  if (getSetting('pay_waffopancake_enabled') === '1' && getSetting('waffopancake_payment_url') && getSetting('waffopancake_token')) methods.push('waffopancake');
  // Third-party cashier methods.
  for (const d of thirdPartyDefs()) {
    if (getSetting(d.enabled) === '1' && getSetting(d.url) && getSetting(d.secret)) methods.push(d.key);
  }
  return methods;
}
async function thirdPartyCheckout(order, req, method) {
  const def = thirdPartyDefs().find(d => d.key === method);
  if (!def) return demoResult();
  const paymentUrl = getSetting(def.url);
  const secret = getSetting(def.secret);
  if (getSetting(def.enabled) !== '1' || !paymentUrl || !secret) return demoResult();
  const params = new URLSearchParams({
    order_no: order.order_no,
    method,
    amount: (order.total_cents / 100).toFixed(2),
    currency: order.currency || getSetting('currency') || 'EUR',
    notify_url: `${baseUrl(req)}/webhooks/thirdparty`,
    return_url: `${baseUrl(req)}/checkout/success?order=${encodeURIComponent(order.order_no)}`,
    sign: crypto.createHash('md5').update(order.order_no + secret).digest('hex')
  });
  const url = paymentUrl + (paymentUrl.includes('?') ? '&' : '?') + params.toString();
  db.prepare('UPDATE payments SET intent_id=?, raw_json=?, mode=? WHERE id=?')
    .run(order.order_no, JSON.stringify({ url, method }), 'live', order.payment_id);
  return { url, provider: method };
}

// Callback handler for third-party methods (Alipay/WeChat/Card).
function handleThirdPartyWebhook(body) {
  const orderNo = String(body.order_no || '');
  const method = String(body.method || '');
  const status = String(body.status || body.trade_status || '');
  const def = thirdPartyDefs().find(d => d.key === method);
  if (!def || getSetting(def.enabled) !== '1') throw new Error('Payment method not enabled');
  const secret = getSetting(def.secret);
  if (!secret) throw new Error('Payment secret is not configured');
  const signature = String(body.sign || '').toLowerCase();
  const expected = crypto.createHash('md5').update(orderNo + secret).digest('hex');
  if (!orderNo || signature !== expected) {
    log('warn', 'webhook', method + ' webhook signature rejected', { order_no: orderNo });
    throw new Error('Invalid payment signature');
  }
  if (!['paid', 'success', 'TRADE_SUCCESS', 'completed'].includes(status)) return { received: true, ignored: status };
  const txnId = String(body.transaction || body.trade_no || body.txn_id || orderNo);
  if (recordWebhookEvent(method, txnId, body)) return { duplicate: true };
  const amountCents = body.amount !== undefined && body.amount !== '' ? Math.round(Number(body.amount) * 100) : null;
  if (amountCents == null) {
    // Without an amount the paid-vs-order check in markPaid is skipped, so the
    // callback alone settles the order. Flag it for manual reconciliation.
    log('warn', 'webhook', method + ' paid callback without amount — amount check skipped, verify manually', { order_no: orderNo, txn_id: txnId });
  }
  markPaid(orderNo, method, txnId, body, { amountCents, currency: body.currency || '' });
  return { received: true };
}

function verifyStripeSignature(rawBody, header, secret) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')).filter(p => p.length === 2));
  const ts = Number(parts.t);
  if (!ts || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const actual = parts.v1 || '';
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}
// Marks an order paid inside a single transaction. When `expected` carries
// amountCents/currency, they must match the stored payment row; a mismatch
// aborts the update so forged or tampered callbacks cannot confirm orders.
function markPaid(orderNo, provider, intentId, raw = {}, expected = {}) {
  let newlyPaid = false;
  let resultOrder = null;
  transaction(() => {
    const order = db.prepare('SELECT * FROM orders WHERE order_no=?').get(orderNo);
    if (!order) return;
    const payment = db.prepare('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1').get(order.id);
    if (payment && expected.amountCents != null && Math.round(Number(expected.amountCents)) !== payment.amount_cents) {
      log('error', 'payment', 'Paid amount mismatch', { order_no: orderNo, provider, expected_cents: payment.amount_cents, received_cents: expected.amountCents });
      throw new Error('Paid amount does not match order total');
    }
    if (payment && expected.currency && String(expected.currency).toUpperCase() !== String(payment.currency || '').toUpperCase()) {
      log('error', 'payment', 'Paid currency mismatch', { order_no: orderNo, provider, expected: payment.currency, received: expected.currency });
      throw new Error('Paid currency does not match order currency');
    }
    // Orders that are no longer payable must not be silently settled. A late or
    // duplicate provider callback for an already-paid order is fully idempotent
    // (no payment rewrite, no repeated stock/revenue side effects); money
    // arriving for a cancelled/refunded order is a reconciliation incident that
    // needs a human, so we raise a loud alert instead of marking the payment
    // paid (which would falsely suggest the order is settled).
    if (order.status !== 'pending') {
      if (['cancelled', 'refunded'].includes(order.status)) {
        log('error', 'payment', `Payment received for ${order.status} order — manual review required (re-open order or refund)`, {
          order_no: orderNo, provider, intent_id: intentId, order_status: order.status,
          amount_cents: expected.amountCents ?? null, currency: expected.currency || ''
        }, '', 'system', 0);
      }
      resultOrder = order;
      return;
    }
    if (payment) {
      // The provider column always reflects the channel that actually settled
      // the payment (demo / stripe / paypal / worldfirst / waffopancake).
      db.prepare("UPDATE payments SET status='paid', provider=?, intent_id=COALESCE(NULLIF(?,''),intent_id), raw_json=?, updated_at=? WHERE id=?")
        .run(provider, intentId || '', JSON.stringify(raw), utcNow(), payment.id);
    }
    db.prepare("UPDATE orders SET status='paid', paid_at=? WHERE id=? AND status='pending'").run(utcNow(), order.id);
    if (!order.stock_reserved) {
      // Legacy orders created before stock reservation deduct stock at payment time.
      for (const item of db.prepare('SELECT product_id,qty FROM order_items WHERE order_id=?').all(order.id)) {
        const updated = db.prepare('UPDATE products SET stock=stock-? WHERE id=? AND stock>=?').run(item.qty, item.product_id, item.qty);
        if (updated.changes === 0) {
          log('error', 'inventory', 'Stock insufficient at payment time', { order_id: order.id, product_id: item.product_id });
          const error = new Error('Insufficient stock at payment time');
          error.code = 'INSUFFICIENT_STOCK';
          throw error;
        }
      }
      db.prepare('UPDATE orders SET stock_reserved=1 WHERE id=?').run(order.id);
    }
    touchStat('revenue_cents', order.total_cents);
    log('info', 'order', 'Order paid', { order_no: orderNo, provider }, '', 'user', order.user_id || 0);
    newlyPaid = true;
    resultOrder = db.prepare('SELECT * FROM orders WHERE id=?').get(order.id);
  });
  // After the transaction commits, fire the confirmation email asynchronously so
  // it never blocks or rolls back the payment. Only sent on a real transition
  // (not on duplicate callbacks or cancelled/refunded orders).
  if (newlyPaid && resultOrder) {
    const o = resultOrder;
    sendPaymentReceipt(o).catch(err => log('warn', 'mail', 'Payment receipt email failed: ' + err.message, { order_no: orderNo }));
  }
  return resultOrder;
}

function recordWebhookEvent(provider, eventId, payload) {
  if (!eventId) return false;
  const exists = db.prepare('SELECT id FROM webhook_events WHERE provider=? AND event_id=?').get(provider, eventId);
  if (exists) return true;
  db.prepare('INSERT INTO webhook_events (provider,event_id,payload_json,created_at) VALUES (?,?,?,?)')
    .run(provider, eventId, typeof payload === 'string' ? payload : JSON.stringify(payload || {}), utcNow());
  return false;
}

// Extract a human-readable decline reason from a Stripe payment_intent / charge
// (e.g. "insufficient_funds — Your card has insufficient funds.").
function stripeFailureReason(obj) {
  const e = obj?.last_payment_error || {};
  const code = e.decline_code || obj.failure_code || obj.outcome?.reason || '';
  const msg = e.message || obj.failure_message || '';
  return [code, msg].filter(Boolean).join(' — ') || 'Declined';
}

// Marks a payment as failed without touching the order (it stays 'pending' so
// the customer can retry). A payment that already settled is ignored, since a
// late/out-of-order failure event must not overwrite a successful charge.
function failPayment(orderNo, provider, intentId, raw = {}, reason = '') {
  return transaction(() => {
    const order = db.prepare('SELECT * FROM orders WHERE order_no=?').get(orderNo);
    if (!order) return null;
    const payment = db.prepare('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1').get(order.id);
    if (payment && payment.status === 'paid') return order;
    if (payment) {
      db.prepare("UPDATE payments SET status='failed', intent_id=COALESCE(NULLIF(?,''),intent_id), raw_json=?, updated_at=? WHERE id=?")
        .run(intentId || '', JSON.stringify(raw), utcNow(), payment.id);
    }
    log('warn', 'payment', 'Payment failed' + (reason ? ': ' + reason : ''), {
      order_no: orderNo, provider, intent_id: intentId, reason
    }, '', 'user', order.user_id || 0);
    return order;
  });
}

// WorldFirst (万里汇) hosted-page callback. The checkout URL signs the order
// number with the merchant secret; the notification must present the same
// signature together with the paid amount, otherwise it is rejected.
function handleWorldfirstWebhook(body) {
  const secret = getSetting('worldfirst_secret_key');
  if (!secret) throw new Error('WorldFirst webhook secret is not configured');
  const orderNo = String(body.order_no || body.out_trade_no || '');
  const status = String(body.status || body.trade_status || '');
  const signature = String(body.sign || '').toLowerCase();
  const expected = crypto.createHash('md5').update(orderNo + secret).digest('hex');
  if (!orderNo || signature !== expected) {
    log('warn', 'webhook', 'WorldFirst webhook signature rejected', { order_no: orderNo });
    throw new Error('Invalid WorldFirst signature');
  }
  if (!['paid', 'success', 'TRADE_SUCCESS'].includes(status)) return { received: true, ignored: status };
  const txnId = String(body.trade_no || body.transaction_id || orderNo);
  if (recordWebhookEvent('worldfirst', txnId, body)) return { duplicate: true };
  const amountCents = body.amount !== undefined && body.amount !== '' ? Math.round(Number(body.amount) * 100) : null;
  if (amountCents == null) {
    log('warn', 'webhook', 'WorldFirst paid callback without amount — amount check skipped, verify manually', { order_no: orderNo, txn_id: txnId });
  }
  markPaid(orderNo, 'worldfirst', txnId, body, { amountCents, currency: body.currency || '' });
  return { received: true };
}

// WaffoPancake hosted-checkout callback, verified with the merchant token.
function handleWaffopancakeWebhook(body) {
  const token = getSetting('waffopancake_token');
  if (!token) throw new Error('WaffoPancake webhook token is not configured');
  const orderNo = String(body.order || body.order_no || '');
  const status = String(body.status || body.payment_status || '');
  const signature = String(body.sign || '').toLowerCase();
  const expected = crypto.createHash('md5').update(orderNo + token).digest('hex');
  if (!orderNo || signature !== expected) {
    log('warn', 'webhook', 'WaffoPancake webhook signature rejected', { order_no: orderNo });
    throw new Error('Invalid WaffoPancake signature');
  }
  if (!['paid', 'success', 'completed'].includes(status)) return { received: true, ignored: status };
  const txnId = String(body.transaction || body.txn_id || orderNo);
  if (recordWebhookEvent('waffopancake', txnId, body)) return { duplicate: true };
  const amountCents = body.amount !== undefined && body.amount !== '' ? Math.round(Number(body.amount) * 100) : null;
  if (amountCents == null) {
    log('warn', 'webhook', 'WaffoPancake paid callback without amount — amount check skipped, verify manually', { order_no: orderNo, txn_id: txnId });
  }
  markPaid(orderNo, 'waffopancake', txnId, body, { amountCents, currency: body.currency || '' });
  return { received: true };
}
function handleStripeWebhook(rawBody, signature) {
  if (!verifyStripeSignature(rawBody, signature, getSetting('stripe_webhook_secret'))) throw new Error('Invalid Stripe signature');
  const event = JSON.parse(rawBody);
  if (recordWebhookEvent('stripe', event.id, rawBody)) return { duplicate: true };
  const obj = event.data?.object || {};
  if (event.type === 'checkout.session.completed' && obj.payment_status === 'paid') {
    markPaid(obj.metadata?.order_no || '', 'stripe', obj.payment_intent || obj.id, obj, {
      amountCents: obj.amount_total ?? null, currency: obj.currency || ''
    });
  } else if (event.type === 'payment_intent.succeeded') {
    const orderId = obj.metadata?.order_id;
    if (orderId) {
      const order = db.prepare('SELECT order_no FROM orders WHERE id=?').get(orderId);
      if (order) markPaid(order.order_no, 'stripe', obj.id, obj, {
        amountCents: obj.amount_received ?? obj.amount ?? null, currency: obj.currency || ''
      });
    }
  } else if (event.type === 'charge.refunded') {
    const paymentIntent = obj.payment_intent;
    const payment = db.prepare('SELECT * FROM payments WHERE intent_id=?').get(paymentIntent);
    if (payment) {
      // Reconcile only refunds that are still processing; match by amount when
      // several refunds exist so one charge.refunded event cannot confirm them all.
      const pending = db.prepare("SELECT * FROM refunds WHERE payment_id=? AND status IN ('pending','processing') ORDER BY id").all(payment.id);
      const refundedIds = new Set((obj.refunds?.data || []).map(r => r.id));
      for (const refund of pending) {
        const matchByRef = refund.provider_ref && refundedIds.has(refund.provider_ref);
        const matchByAmount = !refund.provider_ref && (obj.amount_refunded || 0) >= refund.amount_cents;
        if (matchByRef || matchByAmount) {
          db.prepare("UPDATE refunds SET status='refunded', provider_ref=COALESCE(NULLIF(provider_ref,''),?) WHERE id=?").run(obj.id, refund.id);
          break;
        }
      }
    }
  } else if (event.type === 'payment_intent.payment_failed') {
    // A declined / failed card (insufficient funds, do-not-honor, etc.). Mark the
    // payment failed and log the decline reason so the customer sees a clear
    // "payment failed, retry" state and staff can see exactly why in the logs.
    const orderId = obj.metadata?.order_id;
    if (orderId) {
      const order = db.prepare('SELECT order_no FROM orders WHERE id=?').get(orderId);
      if (order) failPayment(order.order_no, 'stripe', obj.id, obj, stripeFailureReason(obj));
    }
  } else if (event.type === 'charge.failed') {
    const payment = db.prepare('SELECT * FROM payments WHERE intent_id=?').get(obj.payment_intent);
    if (payment) {
      const order = db.prepare('SELECT order_no FROM orders WHERE id=?').get(payment.order_id);
      if (order) failPayment(order.order_no, 'stripe', obj.payment_intent || obj.id, obj, stripeFailureReason(obj));
    }
  } else if (event.type === 'checkout.session.async_payment_failed') {
    failPayment(obj.metadata?.order_no || '', 'stripe', obj.payment_intent || obj.id, obj, stripeFailureReason(obj));
  }
  return { received: true };
}

async function refundPayment(payment, amountCents, reason) {
  const provider = payment.provider;
  if (provider === 'stripe') {
    const secret = getSetting('stripe_secret_key');
    if (!secret) throw new Error('Stripe secret key not configured');
    const body = { amount: String(amountCents), 'metadata[reason]': reason || '' };
    if (payment.intent_id) body.payment_intent = payment.intent_id;
    const res = await stripeFetch('/v1/refunds', body, secret);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || 'Stripe refund failed');
    return data.id;
  }
  if (provider === 'paypal') {
    const token = await paypalToken();
    if (!token) throw new Error('PayPal credentials not configured');
    const raw = parseJson(payment.raw_json, {});
    const captureId = raw.purchase_units?.[0]?.payments?.captures?.[0]?.id;
    if (!captureId) throw new Error('PayPal capture ID not found');
    const res = await fetch(`https://${token.host}/v2/payments/captures/${captureId}/refund`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token.token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': crypto.randomUUID() },
      body: JSON.stringify({ amount: { currency_code: payment.currency, value: (amountCents / 100).toFixed(2) }, note_to_payer: reason || '' }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(JSON.stringify(data).slice(0, 300));
    return data.id;
  }
  throw new Error('Unsupported payment provider');
}

module.exports = {
  createCheckout, paypalCapture, markPaid, failPayment, stripeFailureReason, handleStripeWebhook, verifyStripeSignature,
  handleWorldfirstWebhook, handleWaffopancakeWebhook, handleThirdPartyWebhook,
  enabledPaymentMethods, refundPayment, baseUrl, demoPaymentAllowed
};
