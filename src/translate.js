'use strict';
const { getSetting, log } = require('./db');

const FALLBACK = {
  'linen': '亚麻', 'throw': '盖毯', 'blanket': '毯子', 'desk': '桌面', 'lamp': '台灯',
  'rechargeable': '可充电', 'travel': '旅行', 'backpack': '背包', 'commuter': '通勤',
  'ceramic': '陶瓷', 'mug': '马克杯', 'speckled': '斑点', 'home': '家居', 'living': '生活',
  'tech': '数码', 'gadget': '配件', 'outdoor': '户外', 'water': '防水', 'resistant': ' resistant',
  'recycled': '再生', 'fabric': '面料', 'hand': '手工', 'finished': '制作', 'cotton': '棉',
  'wood': '木质', 'steel': '钢', 'bag': '包', 'chair': '椅子', 'light': '灯', 'warm': '温暖',
  'quality': '品质', 'comfortable': '舒适', 'durable': '耐用', 'everyday': '日常', 'collection': '系列'
};
function localTranslate(text, from, to) {
  const words = String(text).split(/(\s+)/);
  return words.map(w => {
    const key = w.toLowerCase().replace(/[^a-z]/g, '');
    if (to.startsWith('zh') && FALLBACK[key]) return w.replace(/[a-z]+/i, FALLBACK[key]);
    return w;
  }).join('');
}
async function translateText(text, from, to) {
  const value = String(text || '').trim();
  if (!value) return '';
  if (getSetting('translation_enabled') !== '1') return localTranslate(value, from, to);
  try {
    const pair = `${from === 'zh' ? 'zh-CN' : 'en'}|${to === 'zh' ? 'zh-CN' : 'en'}`;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(value.slice(0, 500))}&langpair=${encodeURIComponent(pair)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    const data = await res.json();
    const out = data.responseData?.translatedText;
    if (data.responseStatus === 200 && out && !/MYMEMORY WARNING/.test(out)) return out;
  } catch (err) {
    log('warn', 'translation', 'Translation API unavailable: ' + err.message, { from, to });
  }
  return localTranslate(value, from, to);
}
module.exports = { translateText };
