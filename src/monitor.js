'use strict';
// ── Server health monitor with email alerting ──
// Samples key metrics on an interval. When a metric crosses its threshold it
// sends an alert email (problem + how to resolve). Alerts are de-duplicated so
// a continuously-triggering condition emails at most once per day.
const os = require('node:os');
const { db, getSetting, setSetting, log } = require('./db');
const { sendAlertMail } = require('./mail');
const { amsterdamTime, amsterdamToday } = require('./util');

let lastCpu = cpuSample();
function cpuSample() {
  const cpus = os.cpus();
  const total = cpus.reduce((a, c) => {
    const t = Object.values(c.times).reduce((x, y) => x + y, 0);
    return { idle: a.idle + c.times.idle, total: a.total + t };
  }, { idle: 0, total: 0 });
  return total;
}

async function sampleCpu() {
  const before = lastCpu;
  await new Promise(r => setTimeout(r, 300));
  const after = cpuSample();
  lastCpu = after;
  const totalDiff = after.total - before.total || 1;
  const idleDiff = after.idle - before.idle;
  return Math.max(0, Math.min(100, Math.round((1 - idleDiff / totalDiff) * 100)));
}

function diskInfo() {
  try {
    const fs = require('node:fs');
    // Sample the filesystem that actually holds the app data, not the process
    // CWD (which may differ when launched from another directory).
    const st = fs.statfsSync(require('node:path').join(__dirname, '..'));
    return {
      total: st.blocks * st.bsize,
      free: st.bavail * st.bsize,
      percent: Math.round((1 - (st.bavail * st.bsize) / (st.blocks * st.bsize)) * 100)
    };
  } catch { return { total: 0, free: 0, percent: 0 }; }
}

// Linux "real" memory usage — MemAvailable includes reclaimable cache, so it
// reports the genuinely free memory (os.freemem() only returns MemFree, which
// makes usage look artificially high on Linux).
function memoryPercent() {
  try {
    if (os.platform() === 'linux') {
      const txt = require('node:fs').readFileSync('/proc/meminfo', 'utf8');
      const pick = k => { const m = new RegExp('^' + k + ':\\s+(\\d+)', 'm').exec(txt); return m ? Number(m[1]) * 1024 : 0; };
      const total = pick('MemTotal');
      const avail = pick('MemAvailable') || os.freemem();
      if (total > 0) return Math.round(((total - Math.min(total, avail)) / total) * 100);
    }
  } catch {}
  return Math.round((1 - os.freemem() / os.totalmem()) * 100);
}

function num(setting, fallback) {
  const n = Number(getSetting(setting, fallback));
  return Number.isFinite(n) ? n : Number(fallback);
}

// Build the list of active alerts for the current sample.
function evaluate() {
  const cpu = num('monitor_cpu_threshold', '85');
  const mem = num('monitor_mem_threshold', '90');
  const disk = num('monitor_disk_threshold', '92');
  const alerts = [];

  const memPercent = memoryPercent();
  const dsk = diskInfo();
  const load = os.loadavg()[0];

  // Memory is measured synchronously (always available).
  if (memPercent >= mem) {
    alerts.push({
      key: 'mem',
      severity: memPercent >= mem + 5 ? 'danger' : 'warn',
      title: `Memory usage ${memPercent}%`,
      problem: `Memory usage reached ${memPercent}% (threshold ${mem}%). High memory can slow requests or crash the app.`,
      action: 'Save a backup, then restart the app (sudo systemctl restart arvincommerce). If it stays high, upgrade the server RAM or reduce concurrent image processing.'
    });
  }
  // Disk space.
  if (dsk.total > 0 && (dsk.percent >= disk || dsk.free < 2 * 1024 ** 3)) {
    alerts.push({
      key: 'disk',
      severity: dsk.free < 1 * 1024 ** 3 ? 'danger' : 'warn',
      title: `Disk space ${dsk.percent}% used`,
      problem: `Disk is ${dsk.percent}% full (${(dsk.free / 1024 ** 3).toFixed(1)} GB free). Low disk can fail backups and database writes.`,
      action: 'Delete old backups in Admin → System & backup, remove unused uploads, or expand the disk before the next backup.'
    });
  }
  // Load average (relative to CPU count) — a coarse CPU pressure signal.
  const cores = os.cpus().length || 1;
  if (load > cores * 1.5) {
    alerts.push({
      key: 'load',
      severity: load > cores * 2.5 ? 'danger' : 'warn',
      title: `High load average ${load.toFixed(2)}`,
      problem: `Load average is ${load.toFixed(2)} on ${cores} core(s). The server is overloaded and pages may respond slowly.`,
      action: 'Check traffic spikes, reduce backup/image-processing frequency, or upgrade the server vCPU.'
    });
  }
  return alerts;
}

// De-duplication: store `monitor_last_<key>_<date>` so each alert fires at most
// once per calendar day (UTC).
function shouldSend(key) {
  const today = amsterdamToday();
  return getSetting(`monitor_last_${key}`) !== today;
}
function markSent(key) {
  const today = amsterdamToday();
  setSetting(`monitor_last_${key}`, today);
}

function alertText(a) {
  const lines = [
    `ArvinCommerce — server alert`,
    ``,
    `问题 / Problem: ${a.title}`,
    `${a.problem}`,
    ``,
    `如何处理 / How to resolve:`,
    `${a.action}`,
    ``,
    `时间 / Time: ${amsterdamTime(new Date().toISOString())} (Amsterdam)`,
    `Severity: ${a.severity}`,
    ``,
    `This alert is sent once per day while the condition persists.`
  ];
  return lines.join('\n');
}

// Structured HTML version: severity, problem, and a clear recovery action.
function alertHtml(a) {
  const color = a.severity === 'danger' ? '#b91c1c' : a.severity === 'warn' ? '#b45309' : '#0f766e';
  return [
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:auto;color:#1f2937;line-height:1.6">`,
    `<h2 style="color:${color};margin:0 0 4px">[${String(a.severity).toUpperCase()}] ${a.title}</h2>`,
    `<p style="color:#6b7280;font-size:13px;margin:0 0 16px">时间 / Time: ${amsterdamTime(new Date().toISOString())} (Amsterdam)</p>`,
    `<h3 style="margin:16px 0 6px;font-size:14px;color:#374151">问题 / Problem</h3>`,
    `<p style="margin:0">${a.problem}</p>`,
    `<h3 style="margin:16px 0 6px;font-size:14px;color:#374151">恢复措施 / How to resolve</h3>`,
    `<p style="margin:0">${a.action}</p>`,
    `<p style="color:#9ca3af;font-size:12px;margin-top:20px;border-top:1px solid #e5e7eb;padding-top:12px">${a.footer || 'This alert is sent once per day while the condition persists.'}</p>`,
    `</div>`
  ].join('\n');
}

let firstSiteCheckDone = false;
async function runOnce() {
  if (getSetting('monitor_enabled', '1') !== '1') return;
  const alerts = evaluate();
  for (const a of alerts) {
    if (!shouldSend(a.key)) continue;
    await sendAlertWithRetry(a);
  }
  // Website availability is checked on every cycle but alerted on its own
  // schedule (first failure immediately, then every 2 hours while down).
  if (getSetting('monitor_site_enabled', '1') === '1') {
    if (!firstSiteCheckDone) {
      // The very first check is deferred so the HTTP server has time to bind;
      // otherwise startup can falsely report "website down".
      firstSiteCheckDone = true;
      setTimeout(() => checkSiteAvailability().catch(() => {}), 15000);
    } else {
      await checkSiteAvailability();
    }
  }
}

// ── Website availability ──
// Detects when the public site is unreachable (reverse proxy down, app error
// loop, DB failure). This runs inside the app process, so it only reports
// outages where the process is still alive; a full process crash requires an
// external monitor. First failure alerts immediately, then every 2 hours while
// the site stays down, plus a recovery notice when it comes back.
const SITE_DOWN_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours
let siteDown = false;
function siteTarget() {
  const base = String(getSetting('site_base_url') || '').trim();
  if (base) return base.replace(/\/+$/, '');
  return `http://127.0.0.1:${process.env.PORT || 3000}`;
}
async function checkWebsite() {
  const target = siteTarget();
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(10000), redirect: 'follow' });
    return { ok: res.status < 500, status: res.status, target };
  } catch (e) {
    return { ok: false, status: 0, error: e.message, target };
  }
}
async function sendSiteDownAlert(r) {
  const a = {
    key: 'site_down',
    severity: 'danger',
    title: `Website unreachable${r.status ? ' (HTTP ' + r.status + ')' : ''}`,
    problem: `The website ${r.target} could not be reached. ${r.error ? 'Error: ' + r.error : 'The server returned HTTP ' + r.status + '.'} Visitors are currently unable to access the store.`,
    action: 'Check the web server / reverse proxy (nginx), the app process (systemctl status arvincommerce), the database connection and network. Restart the service if needed, then confirm the site loads again.',
    footer: 'This alert repeats every 2 hours while the site remains down.'
  };
  await sendAlertWithRetry(a, { skipMarkSent: true });
  setSetting('monitor_site_down_alert_at', String(Date.now()));
}
async function checkSiteAvailability() {
  // Maintenance mode intentionally serves 503 on the storefront; that is an
  // expected state, not an outage, so never alert for it.
  if (getSetting('maintenance_mode') === '1' || process.env.MAINTENANCE === '1') {
    if (siteDown) {
      siteDown = false;
      setSetting('monitor_site_down', '0');
    }
    return;
  }
  const r = await checkWebsite();
  if (r.ok) {
    if (siteDown) {
      siteDown = false;
      setSetting('monitor_site_down', '0');
      log('info', 'monitor', 'Website recovered', { target: r.target, status: r.status });
      await sendAlertWithRetry({
        key: 'site_recovered', severity: 'info',
        title: 'Website is back online',
        problem: `The website ${r.target} is reachable again (HTTP ${r.status}).`,
        action: 'No action needed. Alerts for this incident are now cleared.',
        footer: 'Recovery notice — sent once.'
      }, { skipMarkSent: true }).catch(() => {});
    }
    return;
  }
  if (!siteDown) {
    siteDown = true;
    setSetting('monitor_site_down', '1');
    log('error', 'monitor', 'Website down detected', { target: r.target, status: r.status, error: r.error || '' });
    await sendSiteDownAlert(r);
    return;
  }
  // Still down: re-alert every 2 hours.
  const last = Number(getSetting('monitor_site_down_alert_at') || 0);
  if (Date.now() - last >= SITE_DOWN_INTERVAL_MS) {
    await sendSiteDownAlert(r);
  }
}

// ── Retry queue: a failed alert is retried with exponential backoff so a
// transient SMTP outage does not permanently suppress the notification. ──
const RETRY_BACKOFF_MS = [2 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000];
const MAX_ATTEMPTS = 5;
const pending = new Map(); // key -> { alert, attempts, nextAt }

async function sendAlertWithRetry(a, opts = {}) {
  try {
    await sendAlertMail(`[${a.severity}] ${a.title}`, alertText(a), alertHtml(a));
    if (!opts.skipMarkSent) markSent(a.key);
    pending.delete(a.key);
    log('warn', 'monitor', 'Alert email sent: ' + a.title, { key: a.key, severity: a.severity });
  } catch (err) {
    const rec = pending.get(a.key) || { alert: a, attempts: 0, nextAt: 0, opts };
    rec.attempts += 1;
    if (rec.attempts >= MAX_ATTEMPTS) {
      // Give up for now; the next sampling cycle (or next day) will re-trigger.
      pending.delete(a.key);
      log('error', 'monitor', `Alert email failed after ${rec.attempts} attempts, giving up until next cycle: ` + err.message, { key: a.key });
      return;
    }
    rec.nextAt = Date.now() + RETRY_BACKOFF_MS[Math.min(rec.attempts - 1, RETRY_BACKOFF_MS.length - 1)];
    pending.set(a.key, rec);
    log('error', 'monitor', `Alert email failed (attempt ${rec.attempts}/${MAX_ATTEMPTS}), will retry: ` + err.message, { key: a.key, next_at: new Date(rec.nextAt).toISOString() });
  }
}

function processRetries() {
  if (!pending.size) return;
  const now = Date.now();
  for (const [key, rec] of pending) {
    if (rec.nextAt <= now) {
      rec.nextAt = Number.MAX_SAFE_INTEGER; // avoid re-entrant processing while awaiting
      sendAlertWithRetry(rec.alert, rec.opts).catch(() => {});
    }
  }
}

let retryTimer = null;
function startRetryLoop() {
  if (retryTimer) return;
  retryTimer = setInterval(processRetries, 60 * 1000);
  retryTimer.unref();
}

let started = false;
function start(intervalMs = 10 * 60 * 1000) {
  if (started) return;
  started = true;
  startRetryLoop();
  runOnce().catch(() => {});
  const t = setInterval(() => runOnce().catch(() => {}), intervalMs);
  t.unref();
  log('info', 'monitor', 'Health monitor started', { interval_ms: intervalMs });
}

module.exports = { evaluate, runOnce, start, cpuSample, sampleCpu, diskInfo, memoryPercent, shouldSend, markSent, sendAlertWithRetry, processRetries, alertText, alertHtml, checkWebsite, checkSiteAvailability, siteTarget, _pending: pending };
