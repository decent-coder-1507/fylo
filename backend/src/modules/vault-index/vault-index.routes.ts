import { json, Router } from "express";
import { exportIndex, importIndex, InvalidIndexError } from "./vault-index.service";

const router = Router();

router.get("/", async (req, res) => {
    try {
        res.json(await exportIndex());
    } catch (error) {
        console.error("❌ Export Index Error:", error);
        res.status(500).json({ error: "Failed to export the index" });
    }
});

// An index of a large vault is far bigger than the default request limit
router.post("/", json({ limit: "500mb" }), async (req, res) => {
    try {
        res.json(await importIndex(req.body));
    } catch (error: any) {
        console.error("❌ Import Index Error:", error);
        const invalid = error instanceof InvalidIndexError;
        res.status(invalid ? 400 : 500).json({ error: invalid ? error.message : "Failed to import the index" });
    }
});

export default router;
