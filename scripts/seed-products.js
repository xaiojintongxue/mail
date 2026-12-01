'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { db } = require('../src/db');
const catalog = require('../src/catalog');

const dir = path.join(__dirname, '..', 'public', 'uploads', 'products');
fs.mkdirSync(dir, { recursive: true });

async function download(url, target) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok || !String(res.headers.get('content-type') || '').startsWith('image/')) throw new Error('bad image response');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 3000) throw new Error('image too small');
  fs.writeFileSync(target, buf);
}
(async () => {
  let downloaded = 0, fallback = 0;
  for (const p of catalog) {
    const target = path.join(dir, p.slug + '.jpg');
    if (!fs.existsSync(target)) {
      try { await download(`https://images.unsplash.com/${p.image}?w=900&q=80&fit=crop`, target); downloaded++; }
      catch { try { await download(`https://picsum.photos/seed/${p.slug}/900/900`, target); fallback++; }
        catch (err) { console.error('Image failed for', p.slug, err.message); } }
    }
  }
  const now = new Date().toISOString();
  db.exec('DELETE FROM products');
  const insert = db.prepare(`INSERT INTO products
    (slug,sku,name_en,name_zh,desc_en,desc_zh,price_cents,stock,category_id,images_json,status,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,'active',?,?)`);
  for (const p of catalog) {
    insert.run(p.slug, p.sku, p.name_en, p.name_zh, p.desc_en, p.desc_zh, p.price_cents, p.stock, p.category_id,
      JSON.stringify([`/uploads/products/${p.slug}.jpg`]), now, now);
  }
  console.log(`Seeded ${catalog.length} products. Images: ${downloaded} Unsplash, ${fallback} fallback.`);
})().catch(err => { console.error(err); process.exit(1); });
