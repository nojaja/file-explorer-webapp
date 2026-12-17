import express from 'express';
import { accessAuthorizationMiddleware } from '../middlewares/authMiddleware.js'; // 認証＋アクセス権限ミドルウェアに変更
import { getUserPermissions } from '../services/authorizationService.js';
import { logger } from '../util/logger.js';
import { extractRequestEmail } from '../util/requestUser.js';

const router = express.Router();

// 指定ROOT_PATHの権限を返すAPI
// GET /api/permissions?rootPathId=xxx
router.get('/', accessAuthorizationMiddleware, (req, res) => {
  const email = extractRequestEmail(req);
  const rootPathId = req.query.rootPathId;
  if (!email) {
    logger.warn('auth.permissions.unauthenticated', { req, status: 401 });
    return res.status(401).json({ error: '未認証です' });
  }

  if (typeof rootPathId !== 'string' || !rootPathId) return res.status(400).json({ error: 'rootPathId必須' });

  try {
    const permissions = getUserPermissions(email, rootPathId);
    logger.info('auth.permissions.succeeded', { req, status: 200 });
    res.json({ permissions });
  } catch (e) {
    logger.error('auth.permissions.failed', { req, error: e });
    res.status(500).json({ error: '権限取得エラー' });
  }
});

export default router;
