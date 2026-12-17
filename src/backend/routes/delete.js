import express from "express";
import { createRootPathAuthorizationMiddleware } from "../middlewares/authMiddleware.js";
import { deleteFile } from "../services/deleteService.js";

const router = express.Router();

// DELETE /api/delete/file
router.delete("/file", createRootPathAuthorizationMiddleware('delete'), deleteFile);

export default router;
