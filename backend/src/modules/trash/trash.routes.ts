import { Request, Router } from "express";
import { HttpError } from "../../lib/http-error";
import { respondWhenDone } from "../../lib/respond-when-done";
import { deleteSelected, emptyTrash, listTrash, restore, trashFiles } from "./trash.service";

const MAX_SELECTED = 1000;

function idsOf(value: unknown, name: string): string[] {
    const ids = value ?? [];
    if (!Array.isArray(ids) || ids.length > MAX_SELECTED || !ids.every((id) => typeof id === "string")) {
        throw new HttpError(400, `${name} must be a list of up to ${MAX_SELECTED} IDs`);
    }
    return [...new Set(ids)];
}
const selectionOf = ({ body }: Request) => ({ files: idsOf(body?.files, "files"), folders: idsOf(body?.folders, "folders") });

const router = Router();

router.get("/", async (req, res) => {
    const page = Math.floor(Number(req.query.page));
    const limit = Math.floor(Number(req.query.limit));
    res.json(await listTrash(page > 0 ? page : undefined, limit > 0 ? limit : undefined));
});
router.post("/", async (req, res) => { res.json(await trashFiles(idsOf(req.body?.files, "files"))); });
router.post("/restore", (req, res) => {
    const selection = selectionOf(req);
    return respondWhenDone(res, () => restore(selection));
});
router.post("/delete", (req, res) => {
    const selection = selectionOf(req);
    return respondWhenDone(res, () => deleteSelected(selection));
});
router.delete("/", (_req, res) => respondWhenDone(res, emptyTrash));

export default router;
