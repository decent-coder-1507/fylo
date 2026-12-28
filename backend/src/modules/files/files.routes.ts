import { Router } from "express";
import {
    listFilesController,
    getFileController,
    createDownloadLinkController,
    renameFileController,
    deleteFileController,
    searchFilesController,
    checkFilesController,
    repairFileController,
} from "./files.controller";
import { 
    getFilePreviewController, 
    getFileThumbnailAssetController, 
    getFilePreviewAssetController,
    retryFilePreviewController,
} from "../previews/previews.controller";
import uploadsRouter from "../uploads/uploads.routes";

const router = Router();

// Delegate uploads to the new uploads router
router.use("/upload", uploadsRouter);

router.get("/search", searchFilesController);
router.get("/", listFilesController);
router.post("/check", checkFilesController);
router.get("/:id", getFileController);
router.patch("/:id", renameFileController);
router.post("/:id/download-link", createDownloadLinkController);
router.post("/:id/repair", repairFileController);
router.delete("/:id", deleteFileController);

// File Preview Routes
router.get("/:id/preview", getFilePreviewController);
router.post("/:id/preview/retry", retryFilePreviewController);
router.get("/:id/preview/thumbnail", getFileThumbnailAssetController);
router.get("/:id/preview/content", getFilePreviewAssetController);

export default router;
