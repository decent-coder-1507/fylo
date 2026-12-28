import { Router } from "express";
import multer from "multer";
import { TEMP_DIR } from "../../lib/temp-files";
import { PART_SIZE } from "./store-file";
import {
    createUploadSessionController,
    deleteUploadSessionController,
    getUploadSessionController,
    listUploadSessionsController,
    uploadFileController,
    uploadSessionChunkController,
    verifyUploadSessionController,
} from "./uploads.controller";
import { MAX_FILE_SIZE } from "./uploads.service";

const router = Router();

/** Saves uploads under random names. The sender's file name is only ever used as text. */
const receive = (field: string, fileSize: number) =>
    multer({ dest: TEMP_DIR, defParamCharset: "utf8", limits: { fileSize, files: 1 } }).single(field);

router.post(["/", "/upload"], receive("file", MAX_FILE_SIZE), uploadFileController);

router.post("/sessions", createUploadSessionController);
router.get("/sessions", listUploadSessionsController);
router.get("/sessions/:id", getUploadSessionController);
router.delete("/sessions/:id", deleteUploadSessionController);
router.post("/sessions/:id/chunks/:index", receive("chunk", PART_SIZE), uploadSessionChunkController);
router.post("/sessions/:id/verify", verifyUploadSessionController);

export default router;
