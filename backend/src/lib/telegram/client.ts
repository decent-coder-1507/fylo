import fs from "fs";
import path from "path";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import { env } from "../../config/env";
import { configuredProxies, describeProxy, fetchPublicProxies, ProxyConfig, proxyKey } from "./proxies";

const SESSION_FILE = path.join(process.cwd(), ".session");
const LAST_CONNECTION_FILE = path.join(process.cwd(), ".session.proxy");

const CONNECT_TIMEOUT_MS = 10_000;
const CHECK_INTERVAL_MS = 15_000;
const MAX_RETRY_DELAY_MS = 5 * 60_000;
/** GramJS reconnects by itself and then repeats unanswered requests. A new client loses them, so give it time first. */
const REPLACE_AFTER_MS = 60_000;
const PUBLIC_PROXIES_TO_TRY = 50;
const PUBLIC_PROXIES_AT_ONCE = 10;

const readSession = () => {
    if (fs.existsSync(SESSION_FILE)) return fs.readFileSync(SESSION_FILE, "utf8").trim();
    return process.env.TELEGRAM_SESSION?.trim() ?? "";
};
const session = new StringSession(readSession());

/** Whoever has this file is signed in to the Telegram account, so only this user may read it. */
export function saveSession(): void {
    fs.writeFileSync(SESSION_FILE, session.save(), { encoding: "utf8", mode: 0o600 });
    // The mode above only counts for a new file
    fs.chmodSync(SESSION_FILE, 0o600);
}
export const forgetSession = () => fs.rmSync(SESSION_FILE, { force: true });

let activeClient: TelegramClient | undefined;
let connecting: Promise<void> | undefined;
let monitor: NodeJS.Timeout | undefined;
let lastConnectedAt = 0;
let retryAt = 0;
let failures = 0;
let lastError: string | undefined;

/** Why Telegram can't be reached, if it can't. */
export const connectionProblem = () => (activeClient?.connected ? undefined : lastError);

function createClient(proxy: ProxyConfig | null, forSession = session): TelegramClient {
    if (!env.apiId || !env.apiHash) {
        throw new Error("API_ID and API_HASH are not set. Get them from https://my.telegram.org, add them to backend/.env and restart.");
    }
    return new TelegramClient(forSession, env.apiId, env.apiHash, {
        connectionRetries: 1,
        useWSS: false,
        ...(proxy && { proxy: { ...proxy, secret: proxyKey(proxy.secret), socksType: proxy.socksType ?? 5 } as any }),
    });
}

const current = () => (activeClient ??= createClient(null));
const discard = (client?: TelegramClient) => { client?.destroy().catch(() => {}); };

/** Connects and waits for an answer, because a connection can open without any data getting through. */
async function open(client: TelegramClient): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
        await Promise.race([
            (async () => {
                // GramJS reports a failure by returning false, and requests on it would wait forever
                if (!(await client.connect())) throw new Error("no connection");
                await client.isUserAuthorized();
            })(),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("no answer in time")), CONNECT_TIMEOUT_MS); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function connectThrough(proxy: ProxyConfig | null): Promise<boolean> {
    const client = createClient(proxy);
    try {
        await open(client);
    } catch (error: any) {
        console.warn(`⚠️ Could not reach Telegram through ${describeProxy(proxy)}: ${error.message}`);
        discard(client);
        return false;
    }
    discard(activeClient);
    activeClient = client;
    console.log(`✅ Connected to Telegram through ${describeProxy(proxy)}`);
    fs.promises.writeFile(LAST_CONNECTION_FILE, JSON.stringify({ direct: !proxy, proxy }), { mode: 0o600 })
        .catch((error) => console.warn("⚠️ Could not remember the Telegram connection:", error.message));
    return true;
}

/** The proxy that worked last time, unless it is no longer allowed. */
function lastProxy(): ProxyConfig | null {
    try {
        const { proxy } = JSON.parse(fs.readFileSync(LAST_CONNECTION_FILE, "utf8"));
        const isConfigured = configuredProxies().some(({ ip, port }) => ip === proxy?.ip && port === proxy?.port);
        return proxy && (isConfigured || env.telegramFetchPublicProxies) ? proxy : null;
    } catch {
        return null;
    }
}

/** Finds public proxies that work. The account's own sign-in is not used for this: Telegram revokes one it sees in many places at once. */
async function* workingPublicProxies(): AsyncGenerator<ProxyConfig> {
    const proxies = await fetchPublicProxies(PUBLIC_PROXIES_TO_TRY);
    for (let i = 0; i < proxies.length; i += PUBLIC_PROXIES_AT_ONCE) {
        const checks = proxies.slice(i, i + PUBLIC_PROXIES_AT_ONCE).map(async (proxy) => {
            const probe = createClient(proxy, new StringSession(""));
            try {
                await open(probe);
                return proxy;
            } finally {
                discard(probe);
            }
        });
        const first = await Promise.any(checks).catch(() => null);
        if (first) yield first;
    }
}

async function* connectionsToTry(): AsyncGenerator<ProxyConfig | null> {
    const mode = env.telegramProxyMode;
    if (mode === "auto") {
        const last = lastProxy();
        if (last) yield last;
    }
    if (mode !== "proxy") yield null;
    if (mode === "direct") return;
    yield* configuredProxies();
    if (env.telegramFetchPublicProxies) yield* workingPublicProxies();
}

async function connect(): Promise<void> {
    for await (const proxy of connectionsToTry()) {
        if (await connectThrough(proxy)) return;
    }
    throw new Error("Telegram could not be reached. If it is blocked on your network, set TELEGRAM_PROXIES to a proxy you trust.");
}

function connectOnce(): Promise<void> {
    connecting ??= connect()
        .then(() => {
            failures = 0;
            lastError = undefined;
            lastConnectedAt = Date.now();
        }, (error) => {
            lastError = error.message;
            retryAt = Date.now() + Math.min(CHECK_INTERVAL_MS * 2 ** failures++, MAX_RETRY_DELAY_MS);
            throw error;
        })
        .finally(() => { connecting = undefined; });
    return connecting;
}

function keepConnected(): void {
    monitor ??= setInterval(() => {
        const now = Date.now();
        if (activeClient?.connected) {
            lastConnectedAt = now;
        } else if (!connecting && now >= retryAt && now - lastConnectedAt >= REPLACE_AFTER_MS) {
            connectOnce().catch((error) => console.error(`❌ ${error.message}`));
        }
    }, CHECK_INTERVAL_MS);
}

/**
 * The Telegram client. Its connection can be replaced while the server runs, so this passes everything on
 * to the one in use.
 */
export const client = new Proxy({} as TelegramClient, {
    get(_, property) {
        if (property === "connect") {
            return async () => {
                current(); // Without API keys there is nothing to retry
                keepConnected();
                await connectOnce();
                return true;
            };
        }
        if (property === "disconnect") {
            return async () => {
                clearInterval(monitor);
                monitor = undefined;
                await activeClient?.destroy();
            };
        }
        const active = current();
        const value = Reflect.get(active, property, active);
        return typeof value === "function" ? value.bind(active) : value;
    },
    set: (_, property, value) => Reflect.set(current(), property, value),
});
