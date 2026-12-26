import { Router } from "express";
import { listProjectFiles, listProjects, listTags } from "./artifacts.service";

const router = Router();

router.get("/projects", async (_req, res) => { res.json(await listProjects()); });
router.get("/projects/:projectName/versions", async (req, res) => { res.json(await listProjectFiles(req.params.projectName)); });
router.get("/tags", async (_req, res) => { res.json(await listTags()); });

export default router;
