'use strict';
const nodemailer = require('nodemailer');
const { getSetting, log } = require('./db');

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
async function sendSupportMail({ email, message, imagePath }) {
  const to = getSetting('admin_email_en') || getSetting('admin_email_zh');
  if (!to) throw new Error('No support email configured');
  const tx = transport();
  if (!tx) throw new Error('SMTP is not configured');
  const attachments = [];
  if (imagePath) attachments.push({ path: imagePath, filename: require('node:path').basename(imagePath) });
  await tx.sendMail({
    from: getSetting('smtp_from') || getSetting('smtp_user') || to,
    to,
    replyTo: email,
    subject: `[Northstar Support] Question from ${email}`,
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
    subject: `[Northstar Alert] ${subject}`,
    text,
    html: html || undefined
  });
  log('info', 'alert', 'Alert email sent', { to, subject });
}

module.exports = { sendSupportMail, sendAlertMail, transport };
