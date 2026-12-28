import dotenv from "dotenv";

dotenv.config({ quiet: true });

export const env = {
    port: Number(process.env.PORT) || 5000,
    // Other devices can only reach the server when this says so
    host: process.env.HOST?.trim() || "127.0.0.1",
    // "npm start" passes this. During development the web app runs on its own.
    serveWeb: process.argv.includes("--web"),
    clientUrl: process.env.CLIENT_URL?.trim().replace(/\/+$/, "") || "",
    accessToken: process.env.FYLO_ACCESS_TOKEN?.trim() || "",
    apiId: Number(process.env.API_ID),
    apiHash: process.env.API_HASH!,
    phone: process.env.PHONE!,
    telegramProxyMode: (process.env.TELEGRAM_PROXY_MODE || "auto") as "direct" | "proxy" | "auto",
    telegramProxies: process.env.TELEGRAM_PROXIES || "",
    telegramFetchPublicProxies: process.env.TELEGRAM_FETCH_PUBLIC_PROXIES === "true"
}
