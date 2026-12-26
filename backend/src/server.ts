import app from "./app"
import { env } from "./config/env"
import { initTelegram } from "./lib/telegram/auth"
import prisma from "./lib/db/prisma"
import { startWorker } from "./modules/jobs/worker"
import { isWebAppBuilt, serveWebApp } from "./web"


const start = async () => {
    console.log("🔄 Connecting to the database...");
    try {
        await prisma.$connect();
        console.log("✅ Database connected successfully!");
    } catch (err) {
        console.error("⚠️ Database connection check failed on startup. It might still be waking up:", err);
    }

    // Run Telegram initialization in the background to prevent blocking server startup
    initTelegram().catch((err) => {
        console.error("⚠️ Telegram initialization failed on startup (will auto-retry):", err);
    }).then(startWorker);

    if (env.serveWeb) {
        if (isWebAppBuilt()) await serveWebApp(app);
        else console.log("ℹ️ The web app is not built, so only the API is served. To build it, run: npm run setup");
    }

    app.listen(env.port, () => {
        console.log(`🚀 Fylo is running at http://localhost:${env.port}`);
    })
}

start();