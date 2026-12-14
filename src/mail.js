'use strict';
const nodemailer = require('nodemailer');
const path = require('node:path');
const { db, getSetting, log } = require('./db');

function transport() {
  const host = getSetting('smtp_host');
  if (!host) return null;
  return nodemailer.createTransport({
    host,
    port: Number(getSetting('smtp_port') || 587),
    secure: getSetting('smtp_secure') === '1',
    auth: getSetting('smtp_user') ? { user: getSetting('smtp_user'), pass: getSetting('smtp_password') } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });
}

function siteName() {
  return getSetting('site_name_en') || 'ArvinCommerce';
}

// Low-level send used by the transactional helpers below.
async function sendMail({ to, subject, text, html }) {
  const tx = transport();
  if (!tx) throw new Error('SMTP is not configured');
  await tx.sendMail({
    from: getSetting('smtp_from') || getSetting('smtp_user') || to,
    to,
    subject,
    text,
    html: html || undefined
  });
}

async function sendSupportMail({ email, message, imagePath }) {
  const to = getSetting('admin_email_en') || getSetting('admin_email_zh');
  if (!to) throw new Error('No support email configured');
  const tx = transport();
  if (!tx) throw new Error('SMTP is not configured');
  const attachments = [];
  if (imagePath) attachments.push({ path: imagePath, filename: path.basename(imagePath) });
  await tx.sendMail({
    from: getSetting('smtp_from') || getSetting('smtp_user') || to,
    to,
    replyTo: email,
    subject: `[ArvinCommerce Support] Question from ${email}`,
    text: `Customer: ${email}\n\n${message}`,
    attachments
  });
  log('info', 'support', 'Support email sent', { to, email });
}

// Send a monitoring/alert email to the admin mailbox. Falls back to the support
// email when no dedicated alert address is configured.
async function sendAlertMail(subject, text, html) {
  const to = getSetting('alert_email') || getSetting('admin_email_en') || getSetting('admin_email_zh');
  if (!to) throw new Error('No alert email configured');
  const tx = transport();
  if (!tx) throw new Error('SMTP is not configured');
  await tx.sendMail({
    from: getSetting('smtp_from') || getSetting('smtp_user') || to,
    to,
    subject: `[ArvinCommerce Alert] ${subject}`,
    text,
    html: html || undefined
  });
  log('info', 'alert', 'Alert email sent', { to, subject });
}

// ── Transactional customer emails ──

function moneyText(cents, currency) {
  return (Number(cents) / 100).toFixed(2) + ' ' + (currency || 'EUR');
}

function orderItems(orderId) {
  return db.prepare('SELECT * FROM order_items WHERE order_id=?').all(orderId);
}

// Payment confirmation sent after a successful payment.
async function sendPaymentReceipt(order) {
  const to = order.email;
  if (!to) return;
  const items = orderItems(order.id);
  const lines = items.map(i => `- ${i.name_en}${i.name_zh ? ' / ' + i.name_zh : ''}  x${i.qty}  ${moneyText(i.price_cents * i.qty, order.currency)}`).join('\n');
  const total = moneyText(order.total_cents, order.currency);
  const name = siteName();
  const text = [
    `Hi,`,
    ``,
    `Thank you for your order ${order.order_no}. Your payment has been received.`,
    ``,
    `Order summary:`,
    `${lines || '- (no items)'}`,
    `Total: ${total}`,
    ``,
    `We will email you again once your order ships.`,
    ``,
    `— ${name}`
  ].join('\n');
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:auto;color:#1f2937">`,
    `<h2 style="color:#0f766e">Payment received</h2>`,
    `<p>Hi,</p>`,
    `<p>Thank you for your order <strong>${order.order_no}</strong>. Your payment has been received.</p>`,
    `<table style="width:100%;border-collapse:collapse;margin:16px 0">`,
    items.map(i => `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${i.name_en}${i.name_zh ? ' / ' + i.name_zh : ''} × ${i.qty}</td><td align="right" style="border-bottom:1px solid #eee">${moneyText(i.price_cents * i.qty, order.currency)}</td></tr>`).join(''),
    `<tr><td style="padding:8px 0"><strong>Total</strong></td><td align="right" style="padding:8px 0"><strong>${total}</strong></td></tr>`,
    `</table>`,
    `<p>We will email you again once your order ships.</p>`,
    `<p style="color:#6b7280">— ${name}</p>`,
    `</div>`
  ].join('\n');
  await sendMail({ to, subject: `[${name}] Order ${order.order_no} confirmed`, text, html });
  log('info', 'mail', 'Payment receipt email sent', { order_no: order.order_no, to });
}

// Shipping notification sent when an order is marked shipped.
async function sendShippingNotice(order) {
  const to = order.email;
  if (!to) return;
  const name = siteName();
  const carrier = order.carrier || '';
  const tracking = order.tracking_no || '';
  const text = [
    `Hi,`,
    ``,
    `Good news — your order ${order.order_no} has shipped.`,
    carrier ? `Carrier: ${carrier}` : '',
    tracking ? `Tracking number: ${tracking}` : '',
    ``,
    `You can track your order from your account page.`,
    ``,
    `— ${name}`
  ].filter(Boolean).join('\n');
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:auto;color:#1f2937">`,
    `<h2 style="color:#0f766e">Your order has shipped</h2>`,
    `<p>Hi,</p>`,
    `<p>Good news — your order <strong>${order.order_no}</strong> has shipped.</p>`,
    carrier ? `<p><strong>Carrier:</strong> ${carrier}</p>` : '',
    tracking ? `<p><strong>Tracking number:</strong> ${tracking}</p>` : '',
    `<p>You can track your order from your account page.</p>`,
    `<p style="color:#6b7280">— ${name}</p>`,
    `</div>`
  ].filter(Boolean).join('\n');
  await sendMail({ to, subject: `[${name}] Order ${order.order_no} shipped`, text, html });
  log('info', 'mail', 'Shipping notification sent', { order_no: order.order_no, to });
}

// Password-reset email with a one-time link.
async function sendPasswordReset(to, resetUrl) {
  const name = siteName();
  const text = [
    `Hi,`,
    ``,
    `We received a request to reset your password. Click the link below to set a new one (valid for 1 hour):`,
    `${resetUrl}`,
    ``,
    `If you did not request this, you can ignore this email.`,
    ``,
    `— ${name}`
  ].join('\n');
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:auto;color:#1f2937">`,
    `<h2 style="color:#0f766e">Reset your password</h2>`,
    `<p>Hi,</p>`,
    `<p>We received a request to reset your password. Click the button below to set a new one (valid for 1 hour):</p>`,
    `<p><a href="${resetUrl}" style="display:inline-block;background:#0f766e;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none">Reset password</a></p>`,
    `<p>If you did not request this, you can ignore this email.</p>`,
    `<p style="color:#6b7280">— ${name}</p>`,
    `</div>`
  ].join('\n');
  await sendMail({ to, subject: `[${name}] Reset your password`, text, html });
  log('info', 'mail', 'Password reset email sent', { to });
}

module.exports = { sendSupportMail, sendAlertMail, sendPaymentReceipt, sendShippingNotice, sendPasswordReset, sendMail, transport };
