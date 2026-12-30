import { Router } from 'express';
import { query } from '../db.js';
import { requireAuth, requireConfirmed, requireSuperAdmin, wrap } from '../auth.js';
import { approverLink, botStatus, connectBot, decide, disconnectBot } from '../telegram.js';

// Website requests that people send to the Telegram bot (src/telegram.js). Super admins only.
const router = Router();
router.use(requireAuth, requireSuperAdmin);

const answer = (res, result, status = 400) => (result.error ? res.status(status).json(result) : res.json({ ok: true, ...result }));

router.get('/', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT id, sender, body, status, created_at, decided_at FROM change_requests WHERE status <> 'cancelled'
      ORDER BY (status = 'new') DESC, (status = 'approved') DESC, id DESC LIMIT 300`);
  res.json({ bot: await botStatus(), requests: rows });
}));

router.put('/bot', requireConfirmed, wrap(async (req, res) => answer(res, await connectBot(String(req.body?.token || '').trim()))));
router.delete('/bot', requireConfirmed, wrap(async (req, res) => { await disconnectBot(); res.json({ ok: true }); }));
router.post('/link', requireConfirmed, wrap(async (req, res) => answer(res, await approverLink())));

router.patch('/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(404).json({ error: 'Request not found.' });
  if (!['approved', 'rejected', 'done'].includes(req.body?.status)) return res.status(400).json({ error: 'Choose approved, rejected or done.' });
  return answer(res, await decide(id, req.body.status), 409);
}));

export default router;
