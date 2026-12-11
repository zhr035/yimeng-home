import express from 'express';
import { getActiveTitleFont } from '../lib/font-subset.mjs';

export function createPublicRouter(db, getCachedPublicPayload) {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
  });

  router.get('/site', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.json(getCachedPublicPayload());
  });

  router.get('/font-meta', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    const font = getActiveTitleFont();
    res.json(font ? { url: font.url, hash: font.hash, byteLength: font.byteLength } : { url: '', hash: '', byteLength: 0 });
  });

  router.get('/quote', (req, res) => {
    const excludeId = Number(req.query.exclude || 0);
    const rows = db.prepare('SELECT id, content, author FROM quotes WHERE enabled = 1').all();
    if (rows.length === 0) {
      return res.json({ id: 0, content: '世事一场大梦，人生几度秋凉。', author: '苏轼' });
    }
    const pool = rows.length > 1 && excludeId ? rows.filter((r) => r.id !== excludeId) : rows;
    const picked = pool[Math.floor(Math.random() * pool.length)];
    res.json(picked);
  });

  return router;
}
