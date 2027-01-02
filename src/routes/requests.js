import crypto from 'node:crypto';
import { Router } from 'express';
import { query } from '../db.js';
import { requireAuth, requireConfirmed, requireSuperAdmin, wrap } from '../auth.js';
import { limitPerAddress } from '../security.js';
import { approverLink, botStatus, connectBot, decide, developerLink, disconnectBot, removeDeveloper, watchVideo } from '../telegram.js';

// Website requests that people send to the Telegram bot (src/telegram.js). Super admins only.
const router = Router();
router.use(requireAuth, requireSuperAdmin);

const LIST = (not) => `ARRAY(SELECT p.id FROM change_request_pictures p WHERE p.request_id = r.id AND p.media ${not} LIKE 'video/%' ORDER BY p.id)`;
const PICTURES = `${LIST('NOT')} AS pictures, ${LIST('')} AS videos`;
// One picture or video. "only" limits which requests it may belong to.
async function sendPicture(req, res, only = '') {
  const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
  const { rows: [p] } = await query(`SELECT p.media, p.image, p.file_id FROM change_request_pictures p JOIN change_requests r ON r.id = p.request_id WHERE p.id = $1 ${only}`, [id]);
  if (!p) return res.status(404).json({ error: 'Picture not found.' });
  const file = p.image ? p : await watchVideo(p.file_id);
  if (file.error) return res.status(502).json({ error: file.error });
  return res.type(file.media).set('X-Content-Type-Options', 'nosniff').send(file.image);
}

const answer = (res, result, status = 400) => (result.error ? res.status(status).json(result) : res.json({ ok: true, ...result }));

router.get('/', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT id, sender, body, status, created_at, decided_at, ${PICTURES} FROM change_requests r WHERE status <> 'cancelled'
      ORDER BY (status = 'new') DESC, (status = 'approved') DESC, id DESC LIMIT 300`);
  const { rows: [key] } = await query('SELECT created_at, used_at FROM request_key');
  res.json({ bot: await botStatus(), requests: rows, key: key || null });
}));

// The reading key: lets the super admin's own computer see which requests are approved, and nothing else. It is shown
// once and only its hash is kept. A new key replaces the old one.
const hash = (key) => crypto.createHash('sha256').update(key).digest('hex');
router.post('/key', requireConfirmed, wrap(async (req, res) => {
  const key = `nlread_${crypto.randomBytes(32).toString('base64url')}`;
  await query(`INSERT INTO request_key (key_hash) VALUES ($1)
    ON CONFLICT (id) DO UPDATE SET key_hash = EXCLUDED.key_hash, created_at = now(), used_at = NULL`, [hash(key)]);
  res.status(201).json({ key });
}));
router.delete('/key', wrap(async (req, res) => { await query('DELETE FROM request_key'); res.json({ ok: true }); }));

router.put('/bot', requireConfirmed, wrap(async (req, res) => answer(res, await connectBot(String(req.body?.token || '').trim()))));
router.delete('/bot', requireConfirmed, wrap(async (req, res) => { await disconnectBot(); res.json({ ok: true }); }));
router.post('/link', requireConfirmed, wrap(async (req, res) => answer(res, await approverLink())));

// Other developers who get the requests in Telegram too.
router.post('/developers', requireConfirmed, wrap(async (req, res) => answer(res, await developerLink(String(req.body?.name || '').trim().slice(0, 60)))));
router.delete('/developers/:id', wrap(async (req, res) => { if (/^\d{1,9}$/.test(req.params.id)) await removeDeveloper(Number(req.params.id)); res.json({ ok: true }); }));

router.get('/pictures/:id', wrap((req, res) => sendPicture(req, res)));

router.patch('/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(404).json({ error: 'Request not found.' });
  if (!['approved', 'rejected', 'done'].includes(req.body?.status)) return res.status(400).json({ error: 'Choose approved, rejected or done.' });
  return answer(res, await decide(id, req.body.status), 409);
}));

// GET /api/approved-requests with "Authorization: Bearer <reading key>": the approved requests, without who sent them.
// Their pictures: GET /api/approved-requests/pictures/:id with the same key.
export const approvedRequests = Router();
approvedRequests.use(limitPerAddress(60, 1, 'Too many requests. Wait a minute, then try again.'), wrap(async (req, res, next) => {
  const key = (req.get('authorization') || '').replace(/^Bearer /, '').trim();
  const { rowCount } = await query('UPDATE request_key SET used_at = now() WHERE key_hash = $1', [hash(key)]);
  if (!rowCount) return res.status(401).json({ error: 'This reading key does not work.' });
  return next();
}));
approvedRequests.get('/pictures/:id', wrap((req, res) => sendPicture(req, res, "AND r.status = 'approved'")));
approvedRequests.get('/', wrap(async (req, res) => {
  const { rows } = await query(`SELECT id, body, decided_at, ${PICTURES} FROM change_requests r WHERE status = 'approved' ORDER BY id LIMIT 300`);
  return res.json({ requests: rows });
}));

export default router;
