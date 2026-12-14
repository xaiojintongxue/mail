'use strict';
const express = require('express');
const crypto = require('node:crypto');
const { db, getSetting, hashPassword, verifyPassword, passwordNeedsRehash, log, createPasswordResetToken, verifyPasswordResetToken, consumePasswordResetToken } = require('../db');
const { createSession, destroySession, setFlash, safeRedirect, clientIp, utcNow, asyncRoute, clientGeo, deviceInfo, loginAllowed, recordLoginFailure, clearLoginFailures } = require('../util');
const { sendPasswordReset } = require('../mail');
const { t } = require('../i18n');

const router = express.Router();
const seo = (req, title) => ({ pageTitle: `${title} | ${req.locals?.siteName || 'Northstar Supply'}`, pageDescription: title });

// Build the OAuth callback URL. Prefer the configured site base URL so the
// value stays identical no matter how the visitor reached the login page
// (localhost vs 127.0.0.1, http behind a TLS proxy, etc). Google requires an
// exact match against the redirect URI registered in the Cloud console.
function googleRedirectUri(req) {
  const base = String(getSetting('site_base_url') || '').trim();
  if (base) return base.replace(/\/+$/, '') + '/auth/google/callback';
  return `${req.protocol}://${req.get('host')}/auth/google/callback`;
}

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/account');
  res.render('login', {
    pageTitle: req.t('login_title'),
    next: safeRedirect(req.query.next, '/account'),
    googleEnabled: !!(getSetting('google_client_id') && getSetting('google_client_secret'))
  });
});

// Google OAuth login
router.get('/auth/google', (req, res) => {
  const clientId = getSetting('google_client_id');
  const clientSecret = getSetting('google_client_secret');
  if (!clientId || !clientSecret) { setFlash(res, 'error', req.t('error')); return res.redirect('/login'); }
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie('oauth_state', state, { httpOnly: true, maxAge: 300000, sameSite: 'lax' });
  const redirectUri = googleRedirectUri(req);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account'
  });
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + params.toString());
});

router.get('/auth/google/callback', asyncRoute(async (req, res) => {
  const clientId = getSetting('google_client_id');
  const clientSecret = getSetting('google_client_secret');
  const { code, state } = req.query;
  const cookieState = req.cookies?.oauth_state;
  res.clearCookie('oauth_state');
  if (!code || !state || state !== cookieState) {
    setFlash(res, 'error', req.t('invalid_credentials'));
    return res.redirect('/login');
  }
  const redirectUri = googleRedirectUri(req);
  // Exchange code for tokens
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
    signal: AbortSignal.timeout(15000)
  });
  const tokens = await tokenRes.json();
  if (!tokens.access_token) {
    log('warn', 'auth', 'Google OAuth token exchange failed', { error: tokens.error || 'unknown' }, clientIp(req));
    setFlash(res, 'error', req.t('invalid_credentials'));
    return res.redirect('/login');
  }
  // Fetch user info
  const infoRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: 'Bearer ' + tokens.access_token },
    signal: AbortSignal.timeout(10000)
  });
  const info = await infoRes.json();
  if (!info.email) {
    setFlash(res, 'error', req.t('invalid_credentials'));
    return res.redirect('/login');
  }
  const email = info.email.toLowerCase();
  const name = info.name || email.split('@')[0];
  let user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  const geo = await clientGeo(req);
  const device = deviceInfo(req);
  if (!user) {
    const now = utcNow();
    const randomPw = crypto.randomBytes(16).toString('base64url');
    const result = db.prepare(`INSERT INTO users (email,password_hash,password_enc,name,last_login_at,created_at,
      signup_ip,signup_country,signup_device,last_ip,country,device_info)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(email, hashPassword(randomPw), '', name, now, now,
        geo.ip, geo.country, device, geo.ip, geo.country, device);
    user = db.prepare('SELECT * FROM users WHERE id=?').get(Number(result.lastInsertRowid));
    log('info', 'auth', 'User registered via Google', { email, ip: geo.ip, country: geo.country, device }, clientIp(req), 'user', user.id);
  } else if (user.status !== 'active') {
    log('warn', 'auth', 'Google sign-in blocked (account disabled)', { email, status: user.status }, clientIp(req), 'user', user.id);
    setFlash(res, 'error', req.t('account_disabled'));
    return res.redirect('/login');
  } else {
    db.prepare('UPDATE users SET last_login_at=?,last_ip=?,country=?,device_info=? WHERE id=?')
      .run(utcNow(), geo.ip, geo.country, device, user.id);
    log('info', 'auth', 'User signed in via Google', { email, ip: geo.ip, country: geo.country, device }, clientIp(req), 'user', user.id);
  }
  createSession(res, 'user', user.id);
  setFlash(res, 'success', req.t('saved'));
  res.redirect('/account');
}));
router.post('/login', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const ip = clientIp(req);
  if (!loginAllowed(ip, email)) {
    log('warn', 'auth', 'Login blocked (too many attempts)', { email }, ip);
    setFlash(res, 'error', req.t('too_many_attempts'));
    return res.redirect('/login');
  }
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  const passwordOk = user ? verifyPassword(password, user.password_hash) : false;
  if (!user || !passwordOk) {
    recordLoginFailure(ip, email);
    // Attach the user id when the email exists (wrong password) so the failure
    // shows up on that customer's activity log in the admin panel.
    log('warn', 'auth', 'Failed login', { email }, ip, user ? 'user' : '', user ? user.id : 0);
    setFlash(res, 'error', req.t('invalid_credentials'));
    return res.redirect('/login');
  }
  // Only tell the visitor the account is disabled once the password is proven
  // correct, so the message cannot be used to probe which emails exist.
  if (user.status !== 'active') {
    log('warn', 'auth', 'Login blocked (account disabled)', { email, status: user.status }, ip, 'user', user.id);
    setFlash(res, 'error', req.t('account_disabled'));
    return res.redirect('/login');
  }
  clearLoginFailures(ip, email);
  const geo = await clientGeo(req);
  const device = deviceInfo(req);
  // Transparently upgrade legacy salted SHA-256 hashes to scrypt on login.
  if (passwordNeedsRehash(user.password_hash)) {
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(password), user.id);
  }
  db.prepare('UPDATE users SET last_login_at=?,last_ip=?,country=?,device_info=? WHERE id=?')
    .run(utcNow(), geo.ip, geo.country, device, user.id);
  createSession(res, 'user', user.id);
  log('info', 'auth', 'User signed in', { email, ip: geo.ip, country: geo.country, device }, clientIp(req), 'user', user.id);
  res.redirect(safeRedirect(req.body.next, '/account'));
}));

router.get('/register', (req, res) => {
  if (req.user) return res.redirect('/account');
  res.render('register', { pageTitle: req.t('register_title') });
});
router.post('/register', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm_password || '');
  const name = String(req.body.name || '').trim().slice(0, 80);
  if (!name) { setFlash(res, 'error', req.t('err_name_required')); return res.redirect('/register'); }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setFlash(res, 'error', req.t('err_email_invalid')); return res.redirect('/register'); }
  if (password.length < 8) { setFlash(res, 'error', req.t('err_password_short')); return res.redirect('/register'); }
  if (password !== confirm) { setFlash(res, 'error', req.t('err_password_mismatch')); return res.redirect('/register'); }
  if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) {
    setFlash(res, 'error', req.t('err_email_exists'));
    return res.redirect('/register');
  }
  const geo = await clientGeo(req);
  const device = deviceInfo(req);
  const now = utcNow();
  const info = db.prepare(`INSERT INTO users (email,password_hash,password_enc,name,last_login_at,created_at,
    signup_ip,signup_country,signup_device,last_ip,country,device_info)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(email, hashPassword(password), '', name, now, now,
      geo.ip, geo.country, device, geo.ip, geo.country, device);
  const id = Number(info.lastInsertRowid);
  createSession(res, 'user', id);
  log('info', 'auth', 'User registered', { email, ip: geo.ip, country: geo.country, device }, clientIp(req), 'user', id);
  setFlash(res, 'success', req.t('saved'));
  res.redirect('/account');
}));

router.get('/logout', (req, res) => {
  if (req.user) log('info', 'auth', 'User signed out', {}, clientIp(req), 'user', req.user.id);
  destroySession(req, res);
  res.redirect('/');
});

// ── Password reset ──
function resetBaseUrl(req) {
  const base = String(getSetting('site_base_url') || '').trim();
  if (base) return base.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}
router.get('/forgot', (req, res) => {
  if (req.user) return res.redirect('/account');
  res.render('forgot', { pageTitle: req.t('forgot_title') });
});
router.post('/forgot', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setFlash(res, 'error', req.t('err_email_invalid')); return res.redirect('/forgot'); }
  const user = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  // Always show the same message so the response cannot be used to probe which
  // emails are registered.
  if (user) {
    const token = createPasswordResetToken(user.id);
    const resetUrl = `${resetBaseUrl(req)}/reset-password?token=${encodeURIComponent(token)}`;
    try {
      await sendPasswordReset(email, resetUrl);
    } catch (err) {
      log('warn', 'mail', 'Password reset email failed: ' + err.message, { email }, clientIp(req));
    }
    log('info', 'auth', 'Password reset requested', { email }, clientIp(req), 'user', user.id);
  }
  setFlash(res, 'success', req.t('forgot_sent'));
  res.redirect('/forgot');
}));
router.get('/reset-password', (req, res) => {
  if (req.user) return res.redirect('/account');
  const token = String(req.query.token || '');
  if (!token || !verifyPasswordResetToken(token)) {
    setFlash(res, 'error', req.t('reset_invalid'));
    return res.redirect('/forgot');
  }
  res.render('reset-password', { pageTitle: req.t('reset_title'), token });
});
router.post('/reset-password', (req, res) => {
  const token = String(req.body.token || '');
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm_password || '');
  const userId = token ? verifyPasswordResetToken(token) : null;
  if (!userId) { setFlash(res, 'error', req.t('reset_invalid')); return res.redirect('/forgot'); }
  if (password.length < 8) { setFlash(res, 'error', req.t('err_password_short')); return res.redirect('/reset-password?token=' + encodeURIComponent(token)); }
  if (password !== confirm) { setFlash(res, 'error', req.t('err_password_mismatch')); return res.redirect('/reset-password?token=' + encodeURIComponent(token)); }
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(password), userId);
  consumePasswordResetToken(token);
  // Invalidate existing sessions for security.
  db.prepare("DELETE FROM sessions WHERE kind='user' AND ref_id=?").run(userId);
  log('info', 'auth', 'Password reset completed', { user_id: userId }, clientIp(req), 'user', userId);
  setFlash(res, 'success', req.t('reset_done'));
  res.redirect('/login');
});

module.exports = router;
