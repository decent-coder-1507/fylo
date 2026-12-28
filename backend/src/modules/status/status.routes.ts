import { Router } from "express";
import { getOverview, getStatus } from "./status.service";

const router = Router();

router.get("/status", async (_req, res) => { res.json(await getStatus()); });
router.get("/overview", async (req, res) => {
    const recent = Math.floor(Number(req.query.recent));
    res.json(await getOverview(recent >= 1 ? Math.min(recent, 50) : 10));
});

export default router;
