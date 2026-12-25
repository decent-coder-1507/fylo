import { Router } from "express";
import { requireAccess } from "../../middleware/require-access";
import { createShareLinkController, downloadShareLinkController, getShareLinkInfoController } from "./share.controller";

const router = Router();

router.post("/", requireAccess, createShareLinkController);
router.get("/:token", getShareLinkInfoController);
router.get("/:token/download", downloadShareLinkController);

export default router;
