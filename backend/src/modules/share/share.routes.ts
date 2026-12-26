import { json, Router } from "express";
import { requireAccess } from "../../middleware/require-access";
import {
    createShareLinkController,
    deleteShareLinkController,
    downloadShareLinkController,
    getShareLinkInfoController,
    listShareLinksController,
} from "./share.controller";

const router = Router();

router.post("/", requireAccess, json(), createShareLinkController);
router.get("/", requireAccess, listShareLinksController);
router.delete("/:id", requireAccess, deleteShareLinkController);

// Open to visitors
router.get("/:token", getShareLinkInfoController);
router.get("/:token/download", downloadShareLinkController);

export default router;
