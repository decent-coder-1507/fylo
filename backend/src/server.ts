import app from "./app";
import { env } from "./config/env";
import prisma from "./lib/db/prisma";
import { initTelegram } from "./lib/telegram/auth";
import { client } from "./lib/telegram/client";
import { clearTempFiles } from "./lib/temp-files";
import { startWorker, stopWorker } from "./modules/jobs/worker";
import { isWebAppBuilt, serveWebApp } from "./web";

/** Long enough to send a 2 GB file over a slow connection. */
const MAX_REQUEST_MS = 12 * 60 * 60_000;
const SHUTDOWN_LIMIT_MS = 10_000;

try {
    await prisma.$connect();
    console.log("✅ Connected to the database");
} catch (error) {
    console.error("⚠️ The database could not be reached. It may still be waking up:", error);
}

if (env.serveWeb) {
    if (isWebAppBuilt()) await serveWebApp(app);
    else console.log("ℹ️ The web app is not built, so only the API is served. To build it, run: npm run setup");
}

const server = app.listen(env.port, env.host, (error) => {
    if (error) {
        const isTaken = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
        console.error(isTaken ? `❌ Port ${env.port} is already in use. Stop the other program or set PORT.` : error);
        process.exit(1);
    }
    // Only now is it certain that no other server is using this folder
    clearTempFiles();
    const isLocal = env.host === "127.0.0.1";
    console.log(`🚀 Fylo is running at http://localhost:${env.port}${isLocal ? ". Only this computer can open it. To change that, set HOST." : ""}`);

    // In the background, so the web app opens even when Telegram can't be reached
    initTelegram()
        .catch((error) => console.error("⚠️ Not connected to Telegram:", error.message))
        .then(startWorker);
});
server.requestTimeout = MAX_REQUEST_MS;

let stopping = false;
async function shutDown() {
    if (stopping) return;
    stopping = true;
    console.log("Stopping…");
    setTimeout(() => process.exit(1), SHUTDOWN_LIMIT_MS).unref();
    stopWorker();
    await new Promise((resolve) => server.close(resolve));
    await Promise.allSettled([client.disconnect(), prisma.$disconnect()]);
    process.exit(0);
}
process.on("SIGINT", shutDown);
process.on("SIGTERM", shutDown);
