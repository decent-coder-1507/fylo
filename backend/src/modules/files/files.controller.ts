import { Request, Response } from "express";
import { listFilesService, getFileService, streamFileService, deleteFileService, searchFilesService } from "./files.service";
import { checkFiles, repairFile } from "./files.integrity";


export const downloadFileController = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const inline = req.query.inline === "true";
        await streamFileService(id as string, res, { inline });
    } catch (error: any) {
        console.log("❌ Download Error:", error);
        if (!res.headersSent) {
            res.status(500).json({ error: error?.message || "Failed to download file" });
        }
    }
}

export const getFileController = async (req: Request, res: Response) => {
    try {
        const file = await getFileService(req.params.id as string);
        if (!file) {
            return res.status(404).json({ error: "File not found" });
        }
        res.json(file);
    } catch (error: any) {
        console.error("❌ Get File Error:", error);
        res.status(500).json({ error: "Failed to retrieve file" });
    }
};

const MAX_CHECKED_FILES = 100;

const HEARTBEAT_MS = 15_000;

/**
 * Answers with JSON when slow work is done. Checking a large file can take longer than clients and proxies
 * wait for a silent server, so after a while this sends spaces, which JSON allows before the content.
 * By then the status is already 200, so a late failure is reported as { error } in the body.
 */
const respondWhenDone = async (res: Response, work: () => Promise<unknown>, failure: string) => {
    const heartbeat = setInterval(() => {
        if (!res.headersSent) res.type("json");
        res.write(" ");
    }, HEARTBEAT_MS);
    try {
        const result = await work();
        res.headersSent ? res.end(JSON.stringify(result)) : res.json(result);
    } catch (error: any) {
        console.error(`❌ ${failure}:`, error);
        const body = { error: error?.message || failure };
        res.headersSent ? res.end(JSON.stringify(body)) : res.status(500).json(body);
    } finally {
        clearInterval(heartbeat);
    }
};

export const checkFilesController = async (req: Request, res: Response) => {
    const { ids, deep } = req.body ?? {};
    const valid = Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_CHECKED_FILES && ids.every((id) => typeof id === "string");
    if (!valid) {
        return res.status(400).json({ error: `ids must be a list of 1 to ${MAX_CHECKED_FILES} file IDs` });
    }
    await respondWhenDone(res, () => checkFiles(ids, deep === true), "Failed to check files");
};

export const repairFileController = async (req: Request, res: Response) => {
    await respondWhenDone(res, () => repairFile(req.params.id as string), "Failed to repair file");
};

export const listFilesController = async (req: Request, res: Response) => {
    try {
        const parsedPage = req.query.page ? Number(req.query.page) : undefined;
        const parsedLimit = req.query.limit ? Number(req.query.limit) : undefined;

        const result = await listFilesService({
            page: parsedPage && !isNaN(parsedPage) ? parsedPage : undefined,
            limit: parsedLimit && !isNaN(parsedLimit) ? parsedLimit : undefined,
            folderId: req.query.folderId as string,
            search: req.query.search as string,
            projectName: req.query.projectName as string,
            projectVersion: req.query.projectVersion as string,
            commitHash: req.query.commitHash as string,
            branchName: req.query.branchName as string,
            buildEnv: req.query.buildEnv as string,
            tags: req.query.tags as string,
            uploaderName: req.query.uploaderName as string,
            uploaderEmail: req.query.uploaderEmail as string,
            sortBy: req.query.sortBy as any,
            sortOrder: req.query.sortOrder as any
        });

        res.json(result);
    } catch (err) {
        console.log(`❌ List files error: ${err}`)

        res.status(500).json({ error: `Failed to fetch files` })
    }
}

export const searchFilesController = async (req: Request, res: Response) => {
    try {
        const query = req.query.query as string;
        const mode = req.query.mode as any;
        const folderId = req.query.folderId as string;
        const parsedLimit = req.query.limit ? Number(req.query.limit) : undefined;
        const parsedMinScore = req.query.minScore ? Number(req.query.minScore) : undefined;

        const result = await searchFilesService({
            query,
            mode,
            folderId,
            limit: parsedLimit && !isNaN(parsedLimit) ? parsedLimit : undefined,
            minScore: parsedMinScore && !isNaN(parsedMinScore) ? parsedMinScore : undefined,
        });

        res.json(result);
    } catch (err: any) {
        console.error("❌ Search Files Error:", err);
        res.status(500).json({ error: err?.message || "Failed to search files" });
    }
}

export const deleteFileController = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const result = await deleteFileService(id as string);
        res.json(result);
    } catch (error: any) {
        console.error("❌ Delete File Error:", error);
        res.status(500).json({ error: error?.message || "Failed to delete file" });
    }
};