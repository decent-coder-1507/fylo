import { Router } from "express";
import {
    createFolderController,
    deleteFolderController,
    getFolderByIdController,
    listFolderEntriesController,
    listFoldersController,
    renameFolderController,
} from "./folders.controller";

const router = Router();

router.post("/", createFolderController);
router.get("/", listFoldersController);
router.get("/:id", getFolderByIdController);
router.get("/:id/entries", listFolderEntriesController);
router.patch("/:id", renameFolderController);
router.delete("/:id", deleteFolderController);

export default router;
