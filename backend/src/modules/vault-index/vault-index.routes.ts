import { json, Router } from "express";
import { respondWhenDone } from "../../lib/respond-when-done";
import { exportIndex, importIndex } from "./vault-index.service";

const router = Router();

router.get("/", async (_req, res) => { res.json(await exportIndex()); });
// An index of a large vault is far bigger than the default request limit
router.post("/", json({ limit: "500mb" }), (req, res) => respondWhenDone(res, () => importIndex(req.body)));

export default router;
