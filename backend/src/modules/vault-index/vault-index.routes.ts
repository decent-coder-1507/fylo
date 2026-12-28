import { json, Router } from "express";
import { HttpError } from "../../lib/http-error";
import { respondWhenDone } from "../../lib/respond-when-done";
import { backUpIndex, describeBackups, findBackups, restoreBackup } from "./index-backup.service";
import { exportIndex, importIndex } from "./vault-index.service";

const router = Router();

router.get("/", async (_req, res) => { res.json(await exportIndex()); });
// An index of a large vault is far bigger than the default request limit
router.post("/", json({ limit: "500mb" }), (req, res) => respondWhenDone(res, () => importIndex(req.body)));

router.get("/backup", async (_req, res) => { res.json(await describeBackups()); });
router.post("/backup", (_req, res) => respondWhenDone(res, async () => {
    await backUpIndex();
    return describeBackups();
}));
router.get("/backups", async (_req, res) => { res.json(await findBackups()); });
router.post("/backups/:id/restore", json(), (req, res) => {
    const id = Number(req.params.id);
    const password = req.body?.password;
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, "This is not the ID of a backup");
    if (password !== undefined && typeof password !== "string") throw new HttpError(400, "password must be text");
    return respondWhenDone(res, () => restoreBackup(id, password?.trim() || undefined));
});

export default router;
