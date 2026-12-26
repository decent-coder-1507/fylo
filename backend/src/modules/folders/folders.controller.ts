import { Request, Response } from "express";
import { HttpError } from "../../lib/http-error";
import { findFolders, findFolderWithFiles } from "./folders.repository";
import { createFolderService, deleteFolderService } from "./folders.service";

export const createFolderController = async (req: Request, res: Response) => {
    res.status(201).json(await createFolderService(req.body?.name));
};

export const listFoldersController = async (_req: Request, res: Response) => {
    res.json(await findFolders());
};

export const getFolderByIdController = async (req: Request, res: Response) => {
    const folder = await findFolderWithFiles(req.params.id as string);
    if (!folder) throw new HttpError(404, "Folder not found");
    res.json(folder);
};

export const deleteFolderController = async (req: Request, res: Response) => {
    await deleteFolderService(req.params.id as string);
    res.json({ success: true });
};
