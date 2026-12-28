import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import "./fakes.ts";

const { TelegramClient } = await import("telegram");
const { parseProxy, proxyKey } = await import("../src/lib/telegram/proxies.ts");
const { withStallLimit, withTelegramRetries } = await import("../src/lib/telegram/requests.ts");
const { client } = await import("../src/lib/telegram/client.ts");

const connect = mock.method(TelegramClient.prototype, "connect", async function (this: any) {
    this._sender = { isConnected: () => online, disconnect: async () => {} };
    return online;
});
mock.method(TelegramClient.prototype, "isUserAuthorized", async () => true);
const destroy = mock.method(TelegramClient.prototype, "destroy", async () => {});
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((resolve) => setImmediate(resolve)); };
let online = false;
afterEach(async () => { mock.timers.reset(); await client.disconnect(); });

test("it keeps trying when Telegram can't be reached at first, and stops once it can", async () => {
    mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
    await assert.rejects(client.connect(), /could not be reached/);
    const first = connect.mock.callCount();

    for (let i = 0; i < 4; i++) { mock.timers.tick(15_000); await settle(); }
    assert.ok(connect.mock.callCount() > first, "tries again by itself");
    assert.ok(!client.connected);

    online = true;
    for (let i = 0; i < 8; i++) { mock.timers.tick(15_000); await settle(); }
    assert.equal(client.connected, true);
    const connected = connect.mock.callCount();
    for (let i = 0; i < 8; i++) { mock.timers.tick(15_000); await settle(); }
    assert.equal(connect.mock.callCount(), connected);
});

test("a short interruption is left to the library, which repeats what was in flight", async () => {
    mock.timers.enable({ apis: ["setInterval", "Date"], now: 10_000_000 });
    online = true;
    await client.connect();
    mock.timers.tick(15_000); await settle();
    const calls = connect.mock.callCount();
    const destroyed = destroy.mock.callCount();

    online = false;
    mock.timers.tick(45_000); await settle();
    assert.equal(connect.mock.callCount(), calls);
    mock.timers.tick(30_000); await settle();
    assert.ok(connect.mock.callCount() > calls, "a long one is not");
    assert.ok(destroy.mock.callCount() > destroyed, "attempts that failed are closed");
});

test("a transfer that stops moving is given up and told to stop", async () => {
    let progress: any;
    await assert.rejects(withStallLimit((onProgress) => { progress = onProgress; return new Promise(() => {}); }, 20), /stopped answering/);
    assert.equal(progress.isCanceled, true);

    const slow = withStallLimit(async (onProgress) => {
        for (let i = 0; i < 6; i++) { await new Promise((resolve) => setTimeout(resolve, 20)); onProgress(); }
        return "done";
    }, 80);
    assert.equal(await slow, "done", "slow but moving is fine");
});

test("only errors that can pass are repeated", async () => {
    const attempts = async (error: object) => {
        let count = 0;
        await withTelegramRetries(async () => { if (++count === 1) throw Object.assign(new Error("x"), error); }).catch(() => {});
        return count;
    };
    online = true;
    await client.connect();
    assert.equal(await attempts({ code: 400, errorMessage: "CHAT_WRITE_FORBIDDEN" }), 1);
    assert.equal(await attempts({ code: 420, seconds: 7200 }), 1, "too long to wait for");
    assert.equal(await attempts({}), 2);
});

test("proxy addresses are read in the forms people have them", () => {
    const key = "0123456789abcdef0123456789abcdef";
    assert.deepEqual(parseProxy("127.0.0.1:1080"), { ip: "127.0.0.1", port: 1080, MTProxy: false, socksType: 5 });
    assert.deepEqual(parseProxy(" socks5://me:p%40ss@proxy.test:1080 "), { ip: "proxy.test", port: 1080, MTProxy: false, socksType: 5, username: "me", password: "p@ss" });
    for (const link of [`tg://proxy?server=p.test&port=443&secret=${key}`, `https://t.me/proxy?server=p.test&port=443&secret=${key}`, `mtproto://${key}@p.test:443`]) {
        assert.deepEqual(parseProxy(link), { ip: "p.test", port: 443, MTProxy: true, secret: key }, link);
    }
    for (const text of ["", "nonsense", "https://example.com/", "ftp://a.test:21"]) assert.equal(parseProxy(text), null, text);
    assert.equal(proxyKey(`dd${key}`), key);
    assert.equal(proxyKey(`ee${key}676f6f676c652e636f6d`), key);
});
