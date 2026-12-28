import { Request, Response } from "express";
import { HttpError } from "../../lib/http-error";
import { respondWhenDone } from "../../lib/respond-when-done";
import { createDownloadTicket } from "../../middleware/download-ticket";
import { searchFilesService } from "../search/search.service";
import { checkFiles, repairFile } from "./files.integrity";
import { trashFiles } from "../trash/trash.service";
import { sendFile } from "./file-delivery";
import { deleteFileForever, getFileService, getStoredFile, listFilesService, renameFileService } from "./files.service";

export const downloadFileController = async (req: Request, res: Response) => {
    await sendFile(req.params.id as string, req, res, { inline: req.query.inline === "true", allowRange: true });
};

export const createDownloadLinkController = async (req: Request, res: Response) => {
    const { id } = await getStoredFile(req.params.id as string);
    const { ticket, expiresAt } = createDownloadTicket(id);
    res.json({ url: `/api/files/${id}/download?ticket=${ticket}${req.body?.inline ? "&inline=true" : ""}`, expiresAt });
};

export const renameFileController = async (req: Request, res: Response) => {
    res.json(await renameFileService(req.params.id as string, req.body?.path));
};

export const getFileController = async (req: Request, res: Response) => {
    const file = await getFileService(req.params.id as string);
    if (!file) throw new HttpError(404, "File not found");
    res.json(file);
};

const MAX_CHECKED_FILES = 100;

export const checkFilesController = async (req: Request, res: Response) => {
    const { ids, deep } = req.body ?? {};
    const valid = Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_CHECKED_FILES && ids.every((id) => typeof id === "string");
    if (!valid) {
        throw new HttpError(400, `ids must be a list of 1 to ${MAX_CHECKED_FILES} file IDs`);
    }
    await respondWhenDone(res, () => checkFiles(ids, deep === true));
};

export const repairFileController = async (req: Request, res: Response) => {
    await respondWhenDone(res, () => repairFile(req.params.id as string));
};

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const positive = (value: unknown) => (Number(value) > 0 ? Math.floor(Number(value)) : undefined);
const FILTERS = [
    "folderId", "search", "projectName", "projectVersion", "commitHash", "branchName", "buildEnv", "tags",
    "uploaderName", "uploaderEmail", "sortBy", "sortOrder",
] as const;

export const listFilesController = async (req: Request, res: Response) => {
    const filters = Object.fromEntries(FILTERS.map((name) => [name, text(req.query[name])]));
    res.json(await listFilesService({ ...filters, page: positive(req.query.page), limit: positive(req.query.limit) }));
};

export const searchFilesController = async (req: Request, res: Response) => {
    res.json(await searchFilesService({
        query: text(req.query.query) ?? "",
        mode: text(req.query.mode) as any,
        folderId: text(req.query.folderId),
        limit: positive(req.query.limit),
        minScore: positive(Number(req.query.minScore) * 1e6) ? Number(req.query.minScore) : undefined,
    }));
};

/** Moves a file to the trash, or deletes it for good right away if that is asked for. */
export const deleteFileController = async (req: Request, res: Response) => {
    const id = req.params.id as string;
    const isPermanent = req.query.permanent === "true";
    const found = isPermanent ? await deleteFileForever(id, { deletedAt: null }) : (await trashFiles([id])).files > 0;
    if (!found) throw new HttpError(404, "File not found");
    res.json({ success: true });
};
