import fs from "fs";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";
import { Express } from "express";

const WEB_DIR = fileURLToPath(new URL("../../frontend", import.meta.url));

export const isWebAppBuilt = () => fs.existsSync(path.join(WEB_DIR, ".next", "BUILD_ID"));

/**
 * Serves the built web app from this server, so there is one process and one address to look after.
 * Next.js is loaded from the web app's own packages.
 */
export async function serveWebApp(app: Express): Promise<void> {
    const loaded = createRequire(path.join(WEB_DIR, "package.json"))("next");
    const web = (loaded.default ?? loaded)({ dev: false, dir: WEB_DIR });
    await web.prepare();
    const handle = web.getRequestHandler();
    app.use((req, res) => handle(req, res));
}
