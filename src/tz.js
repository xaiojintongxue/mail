'use strict';
// Shop timezone utilities. All user-facing times (payments, emails, product and
// activity scheduling, daily stats aggregation) are expressed in Amsterdam
// time. Storage remains UTC; these helpers convert both ways and correctly
// handle CET/CEST daylight saving. Kept dependency-free so both db.js and
// util.js can use them without a circular import.

const SHOP_TIMEZONE = 'Europe/Amsterdam';

function tzOffsetMs(tz, date) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  const parts = dtf.formatToParts(date);
  const m = {}; for (const p of parts) m[p.type] = p.value;
  const asUTC = Date.UTC(+m.year, +m.month - 1, +m.day, +m.hour, +m.minute, +m.second);
  return asUTC - date.getTime();
}

function timeParts(tz, iso) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  const m = {}; for (const p of dtf.formatToParts(new Date(iso))) m[p.type] = p.value;
  return m;
}

// UTC ISO → Amsterdam local string "YYYY-MM-DD HH:mm:ss".
function amsterdamTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const m = timeParts(SHOP_TIMEZONE, iso);
  return `${m.year}-${m.month}-${m.day} ${m.hour}:${m.minute}:${m.second}`;
}

// Amsterdam local datetime ("YYYY-MM-DD[ T]HH:mm[:ss]") → UTC ISO.
function amsterdamToUtc(local) {
  if (!local) return null;
  let s = String(local).trim().replace(' ', 'T');
  if (s.length === 16) s += ':00';
  if (!/Z$/i.test(s)) s += 'Z'; // treat input as a UTC instant for offset math
  const pseudo = new Date(s);
  if (isNaN(pseudo.getTime())) return null;
  const offset = tzOffsetMs(SHOP_TIMEZONE, pseudo);
  return new Date(pseudo.getTime() - offset).toISOString();
}

// Current Amsterdam date "YYYY-MM-DD" (for "today" aggregation).
function amsterdamToday() {
  return amsterdamTime(new Date().toISOString()).slice(0, 10);
}

module.exports = { SHOP_TIMEZONE, amsterdamTime, amsterdamToUtc, amsterdamToday };
