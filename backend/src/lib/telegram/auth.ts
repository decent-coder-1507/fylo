import { client } from "./client";

/** Whether files can be read from Telegram right now. */
export const isTelegramReady = async (): Promise<boolean> => {
    let timer: NodeJS.Timeout | undefined;
    try {
        if (!client.connected) return false;
        return await Promise.race([
            client.isUserAuthorized(),
            new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 10_000); }),
        ]);
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
};

export const initTelegram = async () => {
    // 1. Connect to Telegram servers
    await client.connect();

    // 2. Check if we are already authorized (logged in)
    const isAuthorized = await client.isUserAuthorized();

    if (!isAuthorized) {
        console.warn("\n⚠️ Telegram client is NOT authorized!");
        console.warn("👉 You can authenticate by connecting your account in the web application UI.\n");
    } else {
        console.log("✅ Telegram Connected (Session loaded successfully)!");
    }
};