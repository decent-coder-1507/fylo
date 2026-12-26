import { Request, Response } from "express";
import { env } from "../../config/env";
import { createShareLink, deleteShareLink, describeSharedFile, downloadSharedFile, listShareLinks } from "./share.service";

const serverUrl = (req: Request) => `${req.protocol}://${req.get("host")}`;
const downloadUrl = (req: Request, token: string) => `${serverUrl(req)}/api/share/${token}/download`;
const shareUrl = (req: Request, token: string) =>
    `${env.clientUrl || (env.serveWeb ? serverUrl(req) : "http://localhost:3000")}/share/${token}`;

const withUrls = <T extends { token: string }>(req: Request, link: T) =>
    ({ ...link, shareUrl: shareUrl(req, link.token), downloadUrl: downloadUrl(req, link.token) });

export const createShareLinkController = async (req: Request, res: Response) => {
    res.json(withUrls(req, await createShareLink(req.body ?? {})));
};

export const listShareLinksController = async (req: Request, res: Response) => {
    const { fileId } = req.query;
    const links = await listShareLinks(typeof fileId === "string" ? fileId : undefined);
    res.json(links.map((link) => withUrls(req, link)));
};

export const deleteShareLinkController = async (req: Request, res: Response) => {
    await deleteShareLink(req.params.id as string);
    res.json({ success: true });
};

export const getShareLinkInfoController = async (req: Request, res: Response) => {
    const token = req.params.token as string;
    res.json({ ...(await describeSharedFile(token)), downloadUrl: downloadUrl(req, token) });
};

export const downloadShareLinkController = async (req: Request, res: Response) => {
    const token = req.params.token as string;
    if (req.method === "HEAD") {
        // Chat apps look at links before anyone opens them. That is not a download.
        await describeSharedFile(token);
        res.end();
        return;
    }
    await downloadSharedFile(token, req, res);
};
