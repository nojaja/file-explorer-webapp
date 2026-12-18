import express from 'express';
import { createRootPathAuthorizationMiddleware } from '../middlewares/authMiddleware.ts';
import { getList } from '../services/listService.ts';

const router = express.Router();

// GET /api/list?path=xxx&rootPathId=xxx
const authorizeList = createRootPathAuthorizationMiddleware('view');
router.get('/', authorizeList, async (req, res) => {
  try {
    const path = req.query.path ?? '/';
    if (typeof path !== 'string') return res.status(400).json({ error: 'パスが不正です' });
    const list = await getList(path, req.authorizedRootPathId);
    res.json(list);
  } catch (e) {
    console.error('[List API] エラー:', e);
    res.status(400).json({ error: e.message });
  }
});

export default router;
