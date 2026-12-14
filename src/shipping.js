'use strict';
const { db, getSetting, log } = require('./db');
const { parseJson, utcNow } = require('./util');

const CARRIERS = [
  { id: 'dhl-express', name: 'DHL Express', country: 'EU / Global', url: 'https://www.dhl.com/global-en/home/tracking.html?tracking-id={no}', code17: '101', afterShip: 'dhl-express' },
  { id: 'dhl-parcel', name: 'DHL Parcel / eCommerce', country: 'EU', url: 'https://www.dhl.com/global-en/home/tracking.html?tracking-id={no}', code17: '1109', afterShip: 'dhl-germany' },
  { id: 'ups', name: 'UPS', country: 'EU / Global', url: 'https://www.ups.com/track?tracknum={no}', code17: '102', afterShip: 'ups' },
  { id: 'fedex', name: 'FedEx', country: 'EU / Global', url: 'https://www.fedex.com/fedextrack/?trknbr={no}', code17: '103', afterShip: 'fedex' },
  { id: 'gls', name: 'GLS', country: 'EU', url: 'https://gls-group.eu/EU/en/parcel-tracking?match={no}', code17: '1177', afterShip: 'gls' },
  { id: 'dpd', name: 'DPD', country: 'EU', url: 'https://www.dpd.com/track-and-trace/{no}', code17: '1118', afterShip: 'dpd' },
  { id: 'hermes', name: 'Hermes Europe', country: 'EU / UK', url: 'https://www.myhermes.de/englisch/tracking/', code17: '1318', afterShip: 'hermes-de' },
  { id: 'royal-mail', name: 'Royal Mail', country: 'UK', url: 'https://www.royalmail.com/track-your-item#/tracking-results/{no}', code17: '1022', afterShip: 'royal-mail' },
  { id: 'postnl', name: 'PostNL', country: 'NL', url: 'https://www.postnl.nl/tracktrace/?B={no}', code17: '1084', afterShip: 'postnl' },
  { id: 'deutsche-post', name: 'Deutsche Post', country: 'DE', url: 'https://www.deutschepost.de/de/s/sendung-verfolgen.html?id={no}', code17: '1041', afterShip: 'deutsch-post' },
  { id: 'chronopost', name: 'Chronopost', country: 'FR', url: 'https://www.chronopost.fr/fr/suivi-colis?numeroDS={no}', code17: '1075', afterShip: 'chronopost-france' },
  { id: 'poste-italiane', name: 'Poste Italiane', country: 'IT', url: 'https://www.poste.it/cerca/index.html#/risultati-spedizioni/{no}', code17: '1043', afterShip: 'poste-italiane' },
  { id: 'swiss-post', name: 'Swiss Post', country: 'CH', url: 'https://www.post.ch/en/private/track-and-trace', code17: '1045', afterShip: 'swiss-post' },
  { id: '4px', name: '4PX', country: 'CN / EU', url: 'https://www.4px.com/track?number={no}', code17: '5029', afterShip: '4px' },
  { id: 'yunexpress', name: 'YunExpress', country: 'CN / EU', url: 'https://www.yunexpress.com/Tracking/{no}', code17: '3173', afterShip: 'yunexpress' },
  // ── China domestic couriers ──
  { id: 'sf-express', name: 'SF Express (顺丰速运)', country: 'CN', url: 'https://www.sf-express.com/chn/sc/waybill/waybill_query', code17: '1001', afterShip: 'sf-express' },
  { id: 'zto', name: 'ZTO Express (中通快递)', country: 'CN', url: 'https://www.zto.com/express/{no}', code17: '1003', afterShip: 'zto' },
  { id: 'yto', name: 'YTO Express (圆通速递)', country: 'CN', url: 'https://www.yto.net.cn/', code17: '1004', afterShip: 'yto' },
  { id: 'sto', name: 'STO Express (申通快递)', country: 'CN', url: 'https://www.sto.cn/', code17: '1005', afterShip: 'sto' },
  { id: 'yunda', name: 'Yunda Express (韵达快递)', country: 'CN', url: 'https://www.yundaex.com/', code17: '1006', afterShip: 'yunda' },
  { id: 'jd-logistics', name: 'JD Logistics (京东物流)', country: 'CN', url: 'https://www.jdl.com/', code17: '1011', afterShip: 'jd-logistics' },
  { id: 'china-post', name: 'China Post (中国邮政)', country: 'CN', url: 'https://www.chinapost.com.cn/', code17: '1009', afterShip: 'china-post' },
  { id: 'ems', name: 'EMS (邮政特快)', country: 'CN', url: 'https://www.ems.com.cn/', code17: '1002', afterShip: 'ems-cn' },
  { id: 'jt-express', name: 'J&T Express (极兔速递)', country: 'CN / SEA', url: 'https://www.jtexpress.com/', code17: '4025', afterShip: 'jt-express' },
  { id: 'best-express', name: 'Best Express (百世快递)', country: 'CN', url: 'https://www.800best.com/', code17: '1008', afterShip: 'best-express' }
];
const cache = new Map();

function carrierById(id) { return CARRIERS.find(c => c.id === id) || { id: id || '', name: id || 'Carrier', url: '' }; }
function officialUrl(carrierId, trackingNo) {
  const c = carrierById(carrierId);
  return c.url ? c.url.replace('{no}', encodeURIComponent(trackingNo)) : '';
}
function localEvents(orderId) {
  return db.prepare('SELECT * FROM tracking_events WHERE order_id=? ORDER BY event_time DESC, id DESC').all(orderId);
}
async function fetchAfterShip(number, carrierId) {
  const key = getSetting('tracking_api_key');
  const slug = carrierById(carrierId).afterShip;
  // AfterShip needs the carrier slug; without one it falls back to number-only
  // (which AfterShip supports but with lower auto-detect accuracy).
  const path = slug
    ? `https://api.aftership.com/v4/trackings/${encodeURIComponent(slug)}/${encodeURIComponent(number)}`
    : `https://api.aftership.com/v4/trackings/${encodeURIComponent(number)}`;
  const res = await fetch(path, {
    headers: { 'aftership-api-key': key },
    signal: AbortSignal.timeout(10000)
  });
  const data = await res.json();
  if (!res.ok || data.meta?.code !== 200) throw new Error(data.meta?.message || 'AfterShip lookup failed');
  const t = data.data.tracking;
  return {
    status: t.status || '',
    checkpoints: (t.checkpoints || []).map(c => ({
      time: c.checkpoint_time || c.created_at || '',
      status: c.state || '',
      description: c.message || '',
      location: [c.city, c.country_name].filter(Boolean).join(', ')
    }))
  };
}
async function fetch17Track(number, carrierId) {
  const key = getSetting('tracking_api_key');
  const carrier = carrierById(carrierId);
  const res = await fetch('https://api.17track.net/track/v2.2/gettrackinfo', {
    method: 'POST',
    headers: { '17token': key, 'Content-Type': 'application/json' },
    body: JSON.stringify([{ number, carrier: carrier.code17 || 0 }]),
    signal: AbortSignal.timeout(10000)
  });
  const data = await res.json();
  if (data.code !== 0) throw new Error(data.message || '17TRACK lookup failed');
  const accepted = data.data?.accepted?.[0];
  const info = accepted?.track_info;
  // 17TRACK may reject a tracking number (not in "accepted"). Surface that
  // clearly instead of returning an empty "live" result.
  if (!info) {
    const rejected = data.data?.rejected?.[0];
    throw new Error(rejected?.message || 'Tracking number not found');
  }
  return {
    status: info?.status?.state_description || info?.status?.state || '',
    checkpoints: (info?.track_events || []).map(e => ({
      time: e.time_iso || e.time || '',
      status: e.status_description || '',
      description: e.description || '',
      location: e.location || ''
    }))
  };
}
async function getTracking(order) {
  const number = (order.tracking_no || '').trim();
  const result = {
    number,
    carrier: carrierById(order.carrier).name,
    officialUrl: number ? officialUrl(order.carrier, number) : '',
    provider: getSetting('tracking_provider') || 'none',
    live: false,
    status: '',
    checkpoints: [],
    localEvents: localEvents(order.id)
  };
  if (!number) return result;
  const cacheKey = `${result.provider}:${order.carrier}:${number}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.at > Date.now() - 15 * 60 * 1000) return { ...result, ...cached.data };
  const key = getSetting('tracking_api_key');
  if (!key || result.provider === 'none') return result;
  try {
    const data = result.provider === 'aftership' ? await fetchAfterShip(number, order.carrier) : await fetch17Track(number, order.carrier);
    cache.set(cacheKey, { at: Date.now(), data });
    return { ...result, ...data, live: true };
  } catch (err) {
    log('warn', 'shipping', 'Tracking lookup failed: ' + err.message, { order_id: order.id, number }, '', 'system', 0);
    return { ...result, error: err.message };
  }
}
function addTrackingEvent(orderId, data) {
  db.prepare('INSERT INTO tracking_events (order_id,status,description,location,event_time,source,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(orderId, data.status || '', data.description || '', data.location || '', data.event_time || utcNow(), data.source || 'manual', utcNow());
}
module.exports = { CARRIERS, carrierById, officialUrl, getTracking, addTrackingEvent, localEvents };
