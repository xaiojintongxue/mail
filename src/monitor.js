'use strict';
// ── Server health monitor with email alerting ──
// Samples key metrics on an interval. When a metric crosses its threshold it
// sends an alert email (problem + how to resolve). Alerts are de-duplicated so
// a continuously-triggering condition emails at most once per day.
const os = require('node:os');
const { db, getSetting, setSetting, log } = require('./db');
const { sendAlertMail } = require('./mail');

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
      action: 'Save a backup, then restart the app (sudo systemctl restart northstar). If it stays high, upgrade the server RAM or reduce concurrent image processing.'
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
  const today = new Date().toISOString().slice(0, 10);
  return getSetting(`monitor_last_${key}`) !== today;
}
function markSent(key) {
  const today = new Date().toISOString().slice(0, 10);
  setSetting(`monitor_last_${key}`, today);
}

function alertText(a) {
  const lines = [
    `Northstar Commerce — server alert`,
    ``,
    `问题 / Problem: ${a.title}`,
    `${a.problem}`,
    ``,
    `如何处理 / How to resolve:`,
    `${a.action}`,
    ``,
    `时间 / Time: ${new Date().toISOString()}`,
    `Severity: ${a.severity}`,
    ``,
    `This alert is sent once per day while the condition persists.`
  ];
  return lines.join('\n');
}

async function runOnce() {
  if (getSetting('monitor_enabled', '1') !== '1') return;
  const alerts = evaluate();
  if (!alerts.length) return;
  for (const a of alerts) {
    if (!shouldSend(a.key)) continue;
    await sendAlertWithRetry(a);
  }
}

// ── Retry queue: a failed alert is retried with exponential backoff so a
// transient SMTP outage does not permanently suppress the notification. ──
const RETRY_BACKOFF_MS = [2 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000];
const MAX_ATTEMPTS = 5;
const pending = new Map(); // key -> { alert, attempts, nextAt }

async function sendAlertWithRetry(a) {
  try {
    await sendAlertMail(`[${a.severity}] ${a.title}`, alertText(a));
    markSent(a.key);
    pending.delete(a.key);
    log('warn', 'monitor', 'Alert email sent: ' + a.title, { key: a.key, severity: a.severity });
  } catch (err) {
    const rec = pending.get(a.key) || { alert: a, attempts: 0, nextAt: 0 };
    rec.attempts += 1;
    if (rec.attempts >= MAX_ATTEMPTS) {
      // Give up for today; the next sampling cycle (or next day) will re-trigger.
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
      sendAlertWithRetry(rec.alert).catch(() => {});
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

module.exports = { evaluate, runOnce, start, cpuSample, sampleCpu, diskInfo, shouldSend, markSent, sendAlertWithRetry, processRetries, _pending: pending };
