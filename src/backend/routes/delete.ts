import express from 'express';
import { createRootPathAuthorizationMiddleware } from '../middlewares/authMiddleware.ts';
import { deleteFile, deleteFiles } from '../services/deleteService.ts';

const router = express.Router();
const authorizeDelete = createRootPathAuthorizationMiddleware('delete');

// DELETE /api/delete/file
router.delete('/file', authorizeDelete, deleteFile);

const parseBatchJson = express.json({ limit: '2mb' });
router.post(
  '/batch',
  authorizeDelete,
  (req, res, next) => {
    parseBatchJson(req, res, (error) => {
      if (!error) return next();
      if (error.status === 413) return res.status(413).json({ error: '一括削除の本文は2 MiBまで指定できます。' });
      return res.status(400).json({ error: '一括削除のJSON本文が不正です。' });
    });
  },
  deleteFiles,
);

export default router;
