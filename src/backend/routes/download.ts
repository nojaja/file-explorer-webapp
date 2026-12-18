import express from 'express';
import { createRootPathAuthorizationMiddleware } from '../middlewares/authMiddleware.ts';
import { downloadFile, downloadFolderZip } from '../services/downloadService.ts';

const router = express.Router();
const authorizeDownload = createRootPathAuthorizationMiddleware('download');

// GET /api/download/file?path=xxx
router.get('/file', authorizeDownload, downloadFile);

// GET /api/download/folder?path=xxx
router.get('/folder', authorizeDownload, downloadFolderZip);

export default router;
