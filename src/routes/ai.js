import { Router } from 'express';
import { requireAuth, requireConfirmed, requireSuperAdmin, wrap } from '../auth.js';
import { PROVIDERS, removeKey, saveKey, settings } from '../aiKeys.js';

// The keys of the AI services (src/aiKeys.js). Super admins only; a key never leaves the server again.
const router = Router();
router.use(requireAuth, requireSuperAdmin);
router.param('name', (req, res, next, name) => (Object.hasOwn(PROVIDERS, name) ? next() : res.status(404).json({ error: 'No such AI service.' })));

router.get('/', wrap(async (req, res) => res.json({ services: await settings() })));
router.put('/:name', requireConfirmed, wrap(async (req, res) => {
  const { error } = await saveKey(req.params.name, String(req.body?.key || '').trim());
  return error ? res.status(400).json({ error }) : res.json({ ok: true });
}));
router.delete('/:name', requireConfirmed, wrap(async (req, res) => { await removeKey(req.params.name); res.json({ ok: true }); }));

export default router;
