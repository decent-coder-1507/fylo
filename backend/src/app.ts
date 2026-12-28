import express from "express";
import cors from "cors";
import { env } from "./config/env";
import { HttpError } from "./lib/http-error";
import { handleErrors } from "./middleware/handle-errors";
import { requireAccess } from "./middleware/require-access";
import { setSecurityHeaders } from "./middleware/security-headers";
import { requireAccessOrTicket } from "./middleware/download-ticket";
import { downloadFileController } from "./modules/files/files.controller";
import statusRoutes from "./modules/status/status.routes";
import filesRoutes from "./modules/files/files.routes";
import foldersRoutes from "./modules/folders/folders.routes";
import authRoutes from "./modules/auth/auth.routes";
import shareRoutes from "./modules/share/share.routes";
import uploadsRoutes from "./modules/uploads/uploads.routes";
import artifactsRoutes from "./modules/artifacts/artifacts.routes";
import aiRoutes from "./modules/ai-processing/ai-processing.routes";
import chatRoutes from "./modules/chat/chat.routes";
import { backupLane } from "./modules/jobs/job-lane";
import trashRoutes from "./modules/trash/trash.routes";
import vaultIndexRoutes from "./modules/vault-index/vault-index.routes";

// Patch BigInt serialization to prevent errors when returning DB objects
(BigInt.prototype as any).toJSON = function () {
    return this.toString();
};

const app = express();
app.disable("x-powered-by");
// Behind a reverse proxy on this machine or a private network, use the address the visitor sees
app.set("trust proxy", ["loopback", "linklocal", "uniquelocal"]);
app.use(setSecurityHeaders);
// Only needed when the web app runs somewhere else: at CLIENT_URL, or on this computer during development
app.use(cors({ origin: [env.clientUrl, /^http:\/\/localhost:\d+$/].filter(Boolean) }));
// For Docker and hosting services to see that the server is up
app.get("/api/health", (_req, res) => { res.json({ ok: true }); });
// Any change may be one that the backup of the index doesn't have yet
app.use("/api", (req, res, next) => {
    if (req.method !== "GET") res.on("finish", () => { if (res.statusCode < 400) backupLane.jobAdded(); });
    next();
});
// Before the general parser, because it accepts much larger requests
app.use("/api/index", requireAccess, vaultIndexRoutes);
// Opening a share link is the only thing a visitor can do without the access token or a download ticket.
// Creating one is protected inside the share routes.
app.use("/api/share", shareRoutes);
app.get("/api/files/:id/download", requireAccessOrTicket, downloadFileController);
app.use("/api", requireAccess, express.json());

app.use("/api", statusRoutes);
app.use("/api/files", filesRoutes);
app.use("/api/folders", foldersRoutes);
app.use("/api/trash", trashRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/uploads", uploadsRoutes);
app.use("/api/artifacts", artifactsRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api", (req, _res, next) => next(new HttpError(404, `There is no ${req.method} ${req.originalUrl.split("?")[0]}`)));
app.use(handleErrors);

export default app;