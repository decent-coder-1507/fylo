import express from "express";
import cors from "cors";
import { HttpError } from "./lib/http-error";
import { handleErrors } from "./middleware/handle-errors";
import { requireAccess } from "./middleware/require-access";
import filesRoutes from "./modules/files/files.routes";
import foldersRoutes from "./modules/folders/folders.routes";
import authRoutes from "./modules/auth/auth.routes";
import shareRoutes from "./modules/share/share.routes";
import uploadsRoutes from "./modules/uploads/uploads.routes";
import artifactsRoutes from "./modules/artifacts/artifacts.routes";
import aiRoutes from "./modules/ai-processing/ai-processing.routes";
import chatRoutes from "./modules/chat/chat.routes";
import vaultIndexRoutes from "./modules/vault-index/vault-index.routes";

// Patch BigInt serialization to prevent errors when returning DB objects
(BigInt.prototype as any).toJSON = function () {
    return this.toString();
};

const allowedOrigins = [
    "http://localhost:3000",
    "http://localhost:3001",
    "https://fylo-vert-six.vercel.app"
];

const app = express();
// Behind a reverse proxy on this machine or a private network, use the address the visitor sees
app.set("trust proxy", ["loopback", "linklocal", "uniquelocal"]);
app.use(cors({
    origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        const isAllowed = allowedOrigins.includes(origin) || origin.startsWith("http://localhost:");
        if (isAllowed) {
            callback(null, true);
        } else {
            callback(null, false);
        }
    },
    credentials: true,
})); // Allow requests from frontend with credentials
// For Docker and hosting services to see that the server is up
app.get("/api/health", (_req, res) => { res.json({ ok: true }); });
// Before the general parser, because it accepts much larger requests
app.use("/api/index", requireAccess, vaultIndexRoutes);
app.use(express.json());

// Opening a share link is the only thing a visitor can do without the access token.
// Creating one is protected inside the share routes.
app.use("/api/share", shareRoutes);
app.use("/api", requireAccess);

app.use("/api/files", filesRoutes);
app.use("/api/folders", foldersRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/uploads", uploadsRoutes);
app.use("/api/artifacts", artifactsRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api", (req, _res, next) => next(new HttpError(404, `There is no ${req.method} ${req.originalUrl.split("?")[0]}`)));
app.use(handleErrors);

export default app;