import { env } from "../../config/env";

const PUBLIC_PROXY_LIST = "https://raw.githubusercontent.com/SoliSpirit/mtproto/master/all_proxies.txt";

export interface ProxyConfig {
    ip: string;
    port: number;
    MTProxy: boolean;
    secret?: string;
    socksType?: 4 | 5;
    username?: string;
    password?: string;
}

export const describeProxy = (proxy: ProxyConfig | null) => (proxy ? `proxy ${proxy.ip}:${proxy.port}` : "a direct connection");

/** Reads tg://proxy and t.me/proxy links, socks4:// and socks5:// addresses, mtproto:// addresses, and host:port. */
export function parseProxy(text: string): ProxyConfig | null {
    const value = text.trim();
    if (!value) return null;

    const plain = value.match(/^([\w.-]+):(\d+)$/);
    if (plain) return { ip: plain[1], port: Number(plain[2]), MTProxy: false, socksType: 5 };

    let url: URL;
    try {
        url = new URL(value.replace(/^tg:\/\//, "https://t.me/"));
    } catch {
        return null;
    }

    if (/^https?:$/.test(url.protocol)) {
        const [server, port, secret] = ["server", "port", "secret"].map((name) => url.searchParams.get(name));
        return server && Number(port) ? { ip: server, port: Number(port), MTProxy: true, secret: secret ?? undefined } : null;
    }

    const port = Number(url.port);
    if (!url.hostname || !port) return null;
    if (/^mtpro(to|xy):$/.test(url.protocol)) {
        const secret = decodeURIComponent(url.username) || url.searchParams.get("secret");
        return { ip: url.hostname, port, MTProxy: true, secret: secret ?? undefined };
    }
    if (/^socks[45]?:$/.test(url.protocol)) {
        return {
            ip: url.hostname, port, MTProxy: false, socksType: url.protocol === "socks4:" ? 4 : 5,
            username: decodeURIComponent(url.username) || undefined, password: decodeURIComponent(url.password) || undefined,
        };
    }
    return null;
}

/** GramJS wants the 16-byte key only, without the prefix and domain that newer secrets carry. */
export const proxyKey = (secret?: string) => secret?.trim().replace(/^(dd|ee)(?=[0-9a-f]{32})/i, "").match(/^[0-9a-f]{32}/i)?.[0] ?? secret;

export const configuredProxies = () =>
    env.telegramProxies.split(",").map(parseProxy).filter((proxy): proxy is ProxyConfig => proxy !== null);

export async function fetchPublicProxies(limit: number): Promise<ProxyConfig[]> {
    try {
        const response = await fetch(PUBLIC_PROXY_LIST, { signal: AbortSignal.timeout(8_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const proxies = new Map<string, ProxyConfig>();
        for (const line of (await response.text()).split("\n")) {
            const proxy = parseProxy(line);
            if (proxy) proxies.set(`${proxy.ip}:${proxy.port}`, proxy);
            if (proxies.size === limit) break;
        }
        return [...proxies.values()];
    } catch (error: any) {
        console.warn(`⚠️ Could not get the list of public proxies: ${error.message}`);
        return [];
    }
}
