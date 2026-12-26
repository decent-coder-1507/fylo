import { Request, Response } from "express";
import { HttpError } from "../../lib/http-error";
import { chatService } from "./chat.service";

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

export const chatController = async (req: Request, res: Response) => {
    const { query, folderId, fileId, limit, history } = req.body ?? {};
    if (!text(query)) throw new HttpError(400, "Query is required.");

    res.json(await chatService({ query, folderId: text(folderId), fileId: text(fileId), limit: Number(limit) || undefined, history }));
};
