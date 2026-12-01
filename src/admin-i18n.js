'use strict';
const map = require('./admin-zh.json');
const keys = Object.keys(map).sort((a, b) => b.length - a.length);

function translateFragment(text) {
  let out = String(text);
  for (const key of keys) {
    if (out.includes(key)) out = out.split(key).join(map[key]);
  }
  return out;
}
function translateAdminHtml(html) {
  let source = String(html);
  const protectedBlocks = [];
  source = source.replace(/<(script|style|textarea|pre|code)\b[^>]*>[\s\S]*?<\/\1>/gi, (match) => {
    protectedBlocks.push(match);
    return `\u0000P${protectedBlocks.length - 1}\u0000`;
  });
  source = source.replace(/\s(title|placeholder)="([^"]*)"/g, (match, attr, value) => ` ${attr}="${translateFragment(value)}"`);
  source = source.replace(/>([^<>]+)</g, (match, text) => '>' + translateFragment(text) + '<');
  source = source.replace(/\u0000P(\d+)\u0000/g, (match, index) => protectedBlocks[Number(index)] || '');
  return source;
}
module.exports = { translateAdminHtml, translateFragment, map };
