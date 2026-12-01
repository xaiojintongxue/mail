'use strict';
const crypto = require('node:crypto');
const { db, getSetting, log, touchStat } = require('./db');
const { utcNow, parseJson } = require('./util');

function baseUrl(req) {
  const configured = getSetting('site_base_url');
  if (configured) return configured.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host')}`;
}
function stripeFetch(path, body, secret) {
  return fetch('https://api.stripe.com' + path, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Stripe-Version': '2024-06-20'
    },
    body: new URLSearchParams(body).toString()
  });
}
async function stripeCheckout(order, items, req) {
  const secret = getSetting('stripe_secret_key');
  if (!secret) return { demo: true };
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
  const res = await stripeFetch('/v1/checkout/sessions', params, secret);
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
  const host = getSetting('paypal_mode') === 'live' ? 'api-m.paypal.com' : 'api-m.sandbox.paypal.com';
  const res = await fetch(`https://${host}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || 'PayPal token failed');
  return { token: data.access_token, host };
}
async function paypalCheckout(order, req) {
  const token = await paypalToken();
  if (!token) return { demo: true };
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
    })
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
    body: '{}'
  });
  const data = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(data).slice(0, 300));
  const capture = data.purchase_units?.[0]?.payments?.captures?.[0];
  if (data.status !== 'COMPLETED' && capture?.status !== 'COMPLETED') throw new Error('PayPal payment not completed');
  db.prepare("UPDATE payments SET status='paid', raw_json=?, updated_at=? WHERE id=?")
    .run(JSON.stringify(data), utcNow(), payment.id);
  markPaid(order.order_no, 'paypal', payment.intent_id, data);
  return data;
}

async function createCheckout(order, req) {
  const provider = getSetting('payment_provider') || 'stripe';
  try {
    if (provider === 'paypal') return await paypalCheckout(order, req);
    if (provider === 'worldfirst') return await worldfirstCheckout(order, req);
    if (provider === 'waffopancake') return await waffopancakeCheckout(order, req);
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
  if (!paymentUrl || !secret) return { demo: true };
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
  if (!paymentUrl || !token) return { demo: true };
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
function markPaid(orderNo, provider, intentId, raw = {}) {
  const order = db.prepare('SELECT * FROM orders WHERE order_no=?').get(orderNo);
  if (!order) return null;
  const payment = db.prepare('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1').get(order.id);
  if (payment) {
    db.prepare("UPDATE payments SET status='paid', intent_id=COALESCE(NULLIF(?,''),intent_id), raw_json=?, updated_at=? WHERE id=?")
      .run(intentId || '', JSON.stringify(raw), utcNow(), payment.id);
  }
  if (order.status === 'pending') {
    db.prepare("UPDATE orders SET status='paid', paid_at=? WHERE id=?").run(utcNow(), order.id);
    for (const item of db.prepare('SELECT product_id,qty FROM order_items WHERE order_id=?').all(order.id)) {
      const updated = db.prepare('UPDATE products SET stock=stock-? WHERE id=? AND stock>=?').run(item.qty, item.product_id, item.qty);
      if (updated.changes === 0) log('error', 'inventory', 'Stock insufficient at payment time', { order_id: order.id, product_id: item.product_id });
    }
    touchStat('revenue_cents', order.total_cents);
    log('info', 'order', 'Order paid', { order_no: orderNo, provider }, '', 'system', 0);
  }
  return db.prepare('SELECT * FROM orders WHERE id=?').get(order.id);
}
function handleStripeWebhook(rawBody, signature) {
  if (!verifyStripeSignature(rawBody, signature, getSetting('stripe_webhook_secret'))) throw new Error('Invalid Stripe signature');
  const event = JSON.parse(rawBody);
  const exists = db.prepare('SELECT id FROM webhook_events WHERE provider=? AND event_id=?').get('stripe', event.id);
  if (exists) return { duplicate: true };
  db.prepare('INSERT INTO webhook_events (provider,event_id,payload_json,created_at) VALUES (?,?,?,?)')
    .run('stripe', event.id, rawBody, utcNow());
  const obj = event.data?.object || {};
  if (event.type === 'checkout.session.completed' && obj.payment_status === 'paid') {
    markPaid(obj.metadata?.order_no || '', 'stripe', obj.payment_intent || obj.id, obj);
  } else if (event.type === 'payment_intent.succeeded') {
    const orderId = obj.metadata?.order_id;
    if (orderId) {
      const order = db.prepare('SELECT order_no FROM orders WHERE id=?').get(orderId);
      if (order) markPaid(order.order_no, 'stripe', obj.id, obj);
    }
  } else if (event.type === 'charge.refunded') {
    const paymentIntent = obj.payment_intent;
    const payment = db.prepare('SELECT * FROM payments WHERE intent_id=?').get(paymentIntent);
    if (payment) {
      db.prepare("UPDATE refunds SET status='refunded', provider_ref=? WHERE payment_id=? AND status IN ('pending','processing')")
        .run(obj.id, payment.id);
    }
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
      body: JSON.stringify({ amount: { currency_code: payment.currency, value: (amountCents / 100).toFixed(2) }, note_to_payer: reason || '' })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(JSON.stringify(data).slice(0, 300));
    return data.id;
  }
  throw new Error('Unsupported payment provider');
}

module.exports = { createCheckout, paypalCapture, markPaid, handleStripeWebhook, verifyStripeSignature, refundPayment, baseUrl };
