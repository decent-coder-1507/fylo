import { Request, Response } from "express";
import { HttpError } from "../../lib/http-error";
import { describeFolder, listFolderEntries } from "./folder-entries";
import { trashFolder } from "../trash/trash.service";
import { findFolder, findFolders, findFolderWithFiles } from "./folders.repository";
import { createFolderService, findOrCreateFolderService, renameFolderService } from "./folders.service";

export const createFolderController = async (req: Request, res: Response) => {
    const { name, reuse } = req.body ?? {};
    if (reuse !== true) return res.status(201).json(await createFolderService(name));
    const { folder, created } = await findOrCreateFolderService(name);
    res.status(created ? 201 : 200).json(folder);
};

export const listFoldersController = async (_req: Request, res: Response) => {
    res.json(await findFolders());
};

export const getFolderByIdController = async (req: Request, res: Response) => {
    if (req.query.files === "false") return res.json(await describeFolder(req.params.id as string));
    const folder = await findFolderWithFiles(req.params.id as string);
    if (!folder) throw new HttpError(404, "Folder not found");
    res.json(folder);
};

export const listFolderEntriesController = async (req: Request, res: Response) => {
    const { path, q, sort, dir, cursor, limit } = req.query;
    const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
    res.json(await listFolderEntries(req.params.id as string, {
        path: text(path),
        search: text(q)?.trim(),
        sort: text(sort),
        descending: dir === "desc",
        cursor: text(cursor),
        limit: Number(limit) >= 1 ? Math.floor(Number(limit)) : undefined,
    }));
};

export const renameFolderController = async (req: Request, res: Response) => {
    res.json(await renameFolderService(req.params.id as string, req.body?.name));
};

export const deleteFolderController = async (req: Request, res: Response) => {
    const folder = await findFolder(req.params.id as string);
    if (!folder) throw new HttpError(404, "Folder not found");
    await trashFolder(folder.id);
    res.json({ success: true });
};
