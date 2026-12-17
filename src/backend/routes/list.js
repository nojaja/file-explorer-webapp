import express from "express";
import { createRootPathAuthorizationMiddleware } from "../middlewares/authMiddleware.js";
import { getDefaultRootPath } from "../services/authorizationService.js";
import { getList } from "../services/listService.js";

const router = express.Router();

// GET /api/list?path=xxx&rootPathId=xxx
const authorizeList = createRootPathAuthorizationMiddleware('view', req =>
  req.query.rootPathId ?? req.session?.selectedRootPathId ?? getDefaultRootPath()?.id
);
router.get("/", authorizeList, async (req, res) => {
  try {
    const path = req.query.path ?? "/";
    const list = await getList(path, req.authorizedRootPathId);
    res.json(list);
  } catch (e) {
    console.error('[List API] エラー:', e);
    res.status(400).json({ error: e.message });
  }
});

export default router;
