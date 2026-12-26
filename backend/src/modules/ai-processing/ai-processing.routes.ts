import { Router } from "express";
import { retryAiProcessing } from "./ai-processing.service";

const router = Router();

router.post("/files/:id/retry", async (req, res) => {
    await retryAiProcessing(req.params.id);
    res.status(202).json({ status: "PENDING" });
});

export default router;
