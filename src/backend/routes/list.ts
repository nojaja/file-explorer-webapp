import express from 'express';
import { createRootPathAuthorizationMiddleware } from '../middlewares/authMiddleware.ts';
import { getList } from '../services/listService.ts';

const router = express.Router();

// GET /api/list?path=xxx&rootPathId=xxx または /api/list?pattern=xxx&rootPathId=xxx
const authorizeList = createRootPathAuthorizationMiddleware('view');
router.get('/', authorizeList, async (req, res) => {
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  res.once('close', disconnect);
  try {
    const { pattern, path: requestedPath } = req.query;
    const path = requestedPath ?? '/';
    if (typeof path !== 'string') return res.status(400).json({ error: 'パスが不正です' });
    if (pattern !== undefined && (typeof pattern !== 'string' || requestedPath !== undefined)) {
      return res.status(400).json({ error: '検索パターンが不正です。' });
    }
    const list = await getList(
      path,
      req.authorizedRootPathId,
      typeof pattern === 'string' ? pattern : undefined,
      controller.signal,
    );
    if (!res.destroyed) res.json(list);
  } catch (e) {
    if (res.destroyed) return;
    console.error('[List API] エラー:', e);
    res.status(400).json({ error: e.message });
  } finally {
    res.off('close', disconnect);
  }
});

export default router;
