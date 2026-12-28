import assert from "node:assert/strict";
import { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { db, tg, TOKEN } from "./fakes.ts";
import { largeFile, newFolder, read, upload } from "./helpers.ts";

const app = (await import("../src/app.ts")).default;
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
after(() => server.close());

const call = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    });
const share = (fileId: string, maxUses: number | null) => {
    const link = { id: `link-${fileId}`, token: `token-${fileId}`, fileId, useCount: 0, maxUses, expiresAt: null };
    db.shareLink.push(link);
    return link;
};

test("a large file downloads complete, with its size and name", async () => {
    const data = largeFile(3);
    const file = await upload("my résumé.bin", data);
    const res = await call(`/files/${file.id}/download`);
    assert.equal(res.headers.get("content-length"), String(data.length));
    assert.match(res.headers.get("content-disposition")!, /filename\*=UTF-8''my%20r%C3%A9sum%C3%A9\.bin/);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(data));
});

test("a file that can't be read is an error, not an empty download", async () => {
    const file = await upload("lost.txt", Buffer.from("lost"));
    tg.get("me")!.delete(file.telegramMessageId);
    const res = await call(`/files/${file.id}/download`);
    assert.equal(res.status, 500);
    assert.match((await res.json()).error, /no longer in Telegram/);
});

test("a download that breaks halfway fails instead of hanging or looking complete", async () => {
    const file = await upload("half.bin", largeFile(4));
    tg.get("me")!.delete(db.fileChunk.find((c) => c.fileId === file.id && c.chunkIndex === 1).telegramMessageId);
    const res = await call(`/files/${file.id}/download`, { signal: AbortSignal.timeout(10_000) });
    await assert.rejects(res.arrayBuffer(), (error: Error) => error.name !== "TimeoutError");
});

test("a share link is used up only by a download that worked", async () => {
    const file = await upload("shared.txt", Buffer.from("shared"));
    const link = share(file.id, 1);
    const [content] = [tg.get("me")!.get(file.telegramMessageId)!];

    tg.get("me")!.delete(file.telegramMessageId);
    const failed = await call(`/share/${link.token}/download`);
    assert.equal(failed.status, 500);
    assert.doesNotMatch(await failed.text(), /Telegram/, "visitors don't see what went wrong inside");
    assert.equal(link.useCount, 0);

    tg.get("me")!.set(file.telegramMessageId, content);
    assert.equal(await (await call(`/share/${link.token}/download`)).text(), "shared");
    assert.equal(link.useCount, 1);
    assert.equal((await call(`/share/${link.token}/download`)).status, 404);
});

test("two visitors can't both take the last use of a link", async () => {
    const file = await upload("once.txt", Buffer.from("once"));
    const link = share(file.id, 1);
    const results = await Promise.all([1, 2, 3].map(() => call(`/share/${link.token}/download`)));
    assert.deepEqual(results.map((res) => res.status).sort(), [200, 404, 404]);
    assert.equal(link.useCount, 1);
});

test("looking at a share link does not use it up", async () => {
    const file = await upload("peek.txt", Buffer.from("peek"));
    const link = share(file.id, 1);
    assert.equal((await call(`/share/${link.token}/download`, { method: "HEAD" })).status, 200);
    assert.equal(link.useCount, 0);
    assert.equal(await (await call(`/share/${link.token}/download`)).text(), "peek");
});

test("only a few visitors can download at once, so they can't take up all the memory", async () => {
    const file = await upload("popular.txt", Buffer.from("popular"));
    const link = share(file.id, null);
    const { client } = await import("../src/lib/telegram/client.ts");
    const { downloadMedia } = client as any;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let waiting = 0;
    (client as any).downloadMedia = async (...args: any[]) => { waiting++; await gate; return downloadMedia(...args); };

    const running = Array.from({ length: 10 }, () => call(`/share/${link.token}/download`));
    while (waiting < 10) await new Promise((resolve) => setTimeout(resolve, 10));
    const refused = await call(`/share/${link.token}/download`);
    assert.equal(refused.status, 503);
    assert.equal(link.useCount, 10, "a refused visitor does not use up the link");

    (client as any).downloadMedia = downloadMedia;
    assert.equal((await call(`/files/${file.id}/download`)).status, 200, "the owner is not affected");
    release();
    assert.ok((await Promise.all(running)).every((res) => res.status === 200));
    assert.equal((await call(`/share/${link.token}/download`)).status, 200);
});

test("answers carry security headers, and other sites can't call the API", async () => {
    for (const path of ["/health", "/folders", "/share/unknown"]) {
        const res = await call(path);
        assert.match(res.headers.get("content-security-policy")!, /default-src 'self'/);
        assert.equal(res.headers.get("x-content-type-options"), "nosniff");
        assert.equal(res.headers.get("x-powered-by"), null);
    }
    const allowed = async (Origin: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/health`, { headers: { Origin } })).headers.get("access-control-allow-origin");
    assert.equal(await allowed("http://localhost:3000"), "http://localhost:3000");
    assert.equal(await allowed("https://evil.example"), null);
    assert.equal(await allowed("http://localhost.evil.example"), null);
});

test("a share link has the limits it was asked for, and can be turned off", async () => {
    const file = await upload("limits.txt", Buffer.from("limits"));
    const create = (limits: object) => call("/share", { method: "POST", body: JSON.stringify({ fileId: file.id, ...limits }) });
    for (const wrong of [{ maxUses: 0 }, { maxUses: -1 }, { maxUses: "abc" }, { maxUses: 1.5 }, { expiresInHours: 0 }, { expiresInHours: -5 }]) {
        assert.equal((await create(wrong)).status, 400, JSON.stringify(wrong));
    }

    const link = await (await create({ maxUses: 2, expiresInHours: 24 })).json();
    assert.equal(link.maxUses, 2);
    assert.ok(Math.abs(new Date(link.expiresAt).getTime() - Date.now() - 24 * 3600_000) < 60_000);
    assert.deepEqual((await (await call(`/share?fileId=${file.id}`)).json()).map((l: any) => l.id), [link.id]);

    assert.equal((await call(`/share/${link.token}`)).status, 200);
    assert.equal((await call(`/share/${link.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await call(`/share/${link.token}`)).status, 404);
    assert.equal((await call(`/share/${link.token}/download`)).status, 404);
});

test("a lost database can be rebuilt from an exported index", async () => {
    const folder = await newFolder("Vault");
    const files = new Map<string, Buffer>();
    for (const [name, data, folderId] of [
        ["src/app.js", Buffer.from("console.log(1)"), folder.id],
        ["video.mp4", largeFile(5), folder.id],
        ["loose.txt", Buffer.from("loose"), undefined],
    ] as const) {
        files.set((await upload(name, data, folderId)).id, data);
    }
    const index = await (await call("/index")).text();

    for (const table of Object.keys(db)) db[table] = [];
    const imported = await (await call("/index", { method: "POST", body: index })).json();
    assert.equal(imported.added.files, JSON.parse(index).files.length);
    for (const [id, data] of files) assert.ok((await read(id)).equals(data));

    const again = await (await call("/index", { method: "POST", body: index })).json();
    assert.deepEqual(again.added, { folders: 0, files: 0 });
});

test("a file that isn't an index is refused", async () => {
    const index = { format: "fylo-index", version: 1, folders: [], files: [] as object[] };
    const files = [{ id: "good", name: "good.txt", folderId: null }, { id: "stray", name: "stray.txt", folderId: "unknown" }];
    for (const body of [{}, [], { ...index, version: 99 }, { ...index, files }]) {
        assert.equal((await call("/index", { method: "POST", body: JSON.stringify(body) })).status, 400);
    }
    assert.ok(!db.file.some((f) => f.id === "good"), "nothing is added from an index that is refused");
});

test("checking files validates its input", async () => {
    for (const body of ["{}", '{"ids":[]}', '{"ids":[{"not":"x"}]}', JSON.stringify({ ids: Array(101).fill("x") })]) {
        assert.equal((await call("/files/check", { method: "POST", body })).status, 400);
    }
});

test("files stored without a type are shown by their extension, except those that can run scripts", async () => {
    const shown = async (name: string) => {
        const { id } = await upload(name, Buffer.from(name));
        const { url } = await (await call(`/files/${id}/download-link`, { method: "POST", body: JSON.stringify({ inline: true }) })).json() as any;
        const { headers } = await call(url.replace("/api", ""));
        return [headers.get("content-type"), headers.get("content-disposition")!.split(";")[0]];
    };
    assert.deepEqual(await shown("docs/a.pdf"), ["application/pdf", "inline"]);
    assert.deepEqual(await shown("a.mp4"), ["video/mp4", "inline"]);
    assert.deepEqual(await shown("a.unknown"), ["application/octet-stream", "attachment"]);
    for (const name of ["a.html", "a.svg"]) assert.equal((await shown(name))[1], "attachment");
});
