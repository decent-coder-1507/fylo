import assert from "node:assert/strict";
import { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { db, install, TOKEN } from "./fakes.ts";

await install();
const app = (await import("../src/app.ts")).default;
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
after(() => server.close());

const call = (method: string, path: string, token?: string) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, {
        method,
        headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        body: method === "POST" ? "{}" : undefined,
    });

const protectedRoutes = [
    ["GET", "/auth/status"], ["POST", "/auth/send-code"], ["POST", "/auth/submit-code"],
    ["POST", "/auth/submit-password"], ["POST", "/auth/logout"],
    ["GET", "/files"], ["GET", "/files/search?query=x"], ["GET", "/files/1/download"], ["DELETE", "/files/1"],
    ["GET", "/files/1"], ["POST", "/files/check"], ["POST", "/files/1/repair"], ["GET", "/index"], ["POST", "/index"],
    ["GET", "/files/1/preview"], ["GET", "/files/1/preview/thumbnail"], ["GET", "/files/1/preview/content"], ["POST", "/files/1/preview/retry"],
    ["POST", "/files/upload"], ["POST", "/uploads"], ["POST", "/uploads/sessions"], ["GET", "/uploads/sessions"],
    ["GET", "/folders"], ["POST", "/folders"], ["DELETE", "/folders/1"],
    ["GET", "/trash"], ["POST", "/trash"], ["DELETE", "/trash"], ["POST", "/trash/restore"], ["POST", "/trash/delete"],
    ["GET", "/index/backup"], ["POST", "/index/backup"], ["GET", "/index/backups"], ["POST", "/index/backups/1/restore"],
    ["GET", "/artifacts/projects"], ["GET", "/artifacts/tags"], ["POST", "/ai/mock-process"], ["POST", "/chat"],
    ["POST", "/share"], ["GET", "/share"], ["DELETE", "/share/1"],
];

for (const [method, path] of protectedRoutes) {
    test(`${method} ${path} is refused without the right token`, async () => {
        for (const token of [undefined, "wrong-token-0123456789", TOKEN.slice(0, -1)]) {
            const res = await call(method, path, token);
            assert.equal(res.status, 401);
            assert.equal((await res.json()).code, "ACCESS_TOKEN_REQUIRED");
        }
    });
}

test("the right token is accepted", async () => {
    assert.equal((await call("GET", "/folders", TOKEN)).status, 200);
    assert.equal((await call("GET", "/auth/status", TOKEN)).status, 200);
});

test("a share link opens without a token", async () => {
    db.file.push({ id: "shared", name: "shared.txt", size: 1, telegramMessageId: 1 });
    db.shareLink.push({ id: "link", token: "share-token", fileId: "shared", useCount: 0, maxUses: null, expiresAt: null });
    assert.equal((await call("GET", "/share/share-token")).status, 200);
});

test("the health check needs no token and says nothing else", async () => {
    const response = await call("GET", "/health");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
});

test("pages may only run the server's own code, including the checksums of large uploads", async () => {
    const policy = (await call("GET", "/health")).headers.get("content-security-policy") ?? "";
    assert.match(policy, /script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval';/);
    assert.match(policy, /default-src 'self'/);
});
