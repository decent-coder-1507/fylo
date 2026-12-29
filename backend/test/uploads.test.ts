import "./postgres.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { pg, prisma } from "./postgres.ts";

const { install, tg, TOKEN } = await import("./fakes.ts");
const { client } = await install();
const { largeFile, messageCount, newFolder, read, upload } = await import("./helpers.ts");
const { deleteFileForever } = await import("../src/modules/files/files.service.ts");
const { deleteFolderForever } = await import("../src/modules/folders/folders.service.ts");
const { clearTempFiles } = await import("../src/lib/temp-files.ts");
const app = (await import("../src/app.ts")).default;

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
after(async () => { server.close(); await pg.close(); });

const api = async (method: string, path: string, body?: FormData | object, headers: Record<string, string> = {}) => {
    const isForm = body instanceof FormData;
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, {
        method,
        headers: { Authorization: `Bearer ${TOKEN}`, ...(body && !isForm && { "Content-Type": "application/json" }), ...headers },
        body: isForm ? body : body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as any };
};
const form = (field: string, data: Buffer, name: string, fields: Record<string, string> = {}) => {
    const result = new FormData();
    for (const [key, value] of Object.entries(fields)) result.append(key, value);
    result.append(field, new Blob([new Uint8Array(data)]), name);
    return result;
};
const PART = 10 * 1024 * 1024;
const partsOf = (data: Buffer) => [data.subarray(0, PART), data.subarray(PART)];
const sendPart = (id: string, index: number, data: Buffer) =>
    api("POST", `/uploads/sessions/${id}/chunks/${index}`, form("chunk", data, "part"), { "X-Chunk-Checksum": createHash("sha256").update(data).digest("hex") });
const startSession = async (name: string, size: number, folderId?: string) =>
    (await api("POST", "/uploads/sessions", { fileName: name, size, folderId })).body;
/** Holds the next call of a Telegram method until released, to put another request in the middle of it. */
const pause = (method: "getMessages" | "sendFile" | "deleteMessages") => {
    const original = (client as any)[method];
    let release!: () => void;
    let started!: () => void;
    const reached = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    (client as any)[method] = async (...args: any[]) => {
        (client as any)[method] = original;
        started();
        await gate;
        return original(...args);
    };
    return { reached, release };
};
const pendingTempFiles = () => (fs.existsSync("uploads/tmp") ? fs.readdirSync("uploads/tmp") : []);

test("cancelling while a part is on its way leaves nothing behind in Telegram", async () => {
    const folder = await newFolder("Cancelled");
    const data = largeFile(9);
    const { id } = await startSession("cancelled.zip", data.length, folder.id);
    await sendPart(id, 0, partsOf(data)[0]);
    const before = messageCount();
    const { reached, release } = pause("sendFile");
    const late = sendPart(id, 1, partsOf(data)[1]);
    await reached;
    assert.equal((await api("DELETE", `/uploads/sessions/${id}`)).status, 200);
    release();
    assert.equal((await late).status, 404);
    assert.equal(messageCount(), before - 1);
    assert.equal(tg.get(String(folder.telegramId))?.size ?? 0, 0);
});

test("a large file arrives in parts, in any order and at the same time", async () => {
    const folder = await newFolder("Parts");
    const data = largeFile(1);
    const session = await startSession("build.zip", data.length, folder.id);
    const [first, second] = partsOf(data);
    const results = await Promise.all([sendPart(session.id, 1, second), sendPart(session.id, 0, first)]);
    assert.deepEqual(results.map((r) => r.status), [200, 200]);
    const done = await api("POST", `/uploads/sessions/${session.id}/verify`);
    assert.equal(done.status, 200);
    assert.equal(done.body.folderId, folder.id);
    assert.ok((await read(done.body.id)).equals(data));
});

test("sending a part twice stores it once, and finishing twice gives the same file", async () => {
    const data = largeFile(2);
    const session = await startSession("twice.zip", data.length);
    const before = messageCount();
    const [first, second] = partsOf(data);
    await Promise.all([sendPart(session.id, 0, first), sendPart(session.id, 0, first), sendPart(session.id, 1, second)]);
    assert.equal(messageCount() - before, 2);

    const finished = await Promise.all([1, 2].map(() => api("POST", `/uploads/sessions/${session.id}/verify`)));
    assert.equal(finished[0].body.id, finished[1].body.id);
    assert.equal(await prisma.file.count({ where: { name: "twice.zip" } }), 1);
});

test("a part of the wrong size or content is refused", async () => {
    const data = largeFile(3);
    const session = await startSession("short.bin", data.length);
    assert.equal((await sendPart(session.id, 0, Buffer.from("x"))).status, 400);
    const damaged = await api("POST", `/uploads/sessions/${session.id}/chunks/1`, form("chunk", partsOf(data)[1], "part"), { "X-Chunk-Checksum": "0".repeat(64) });
    assert.equal(damaged.status, 400);
    assert.equal((await sendPart(session.id, 7, Buffer.from("x"))).status, 400);
    assert.equal((await api("POST", `/uploads/sessions/${session.id}/verify`)).status, 400);
    assert.deepEqual(pendingTempFiles(), []);
});

test("an unknown folder is refused instead of falling back to Saved Messages", async () => {
    assert.equal((await api("POST", "/uploads/sessions", { fileName: "a.bin", size: 5, folderId: "gone" })).status, 404);
    assert.equal((await api("POST", "/uploads", form("file", Buffer.from("x"), "a.txt", { folderId: "gone" }))).status, 404);
    assert.deepEqual(pendingTempFiles(), []);
});

test("a folder deleted during an upload stops it", async () => {
    const folder = await newFolder("Short-lived");
    const data = largeFile(4);
    const session = await startSession("late.zip", data.length, folder.id);
    await sendPart(session.id, 0, partsOf(data)[0]);
    await deleteFolderForever(folder.id, {});
    assert.equal((await sendPart(session.id, 1, partsOf(data)[1])).status, 404);

    const other = await newFolder("Also short-lived");
    const sending = pause("sendFile");
    const uploading = upload("small.txt", Buffer.from("small"), other.id);
    await sending.reached;
    await deleteFolderForever(other.id, {});
    sending.release();
    await assert.rejects(uploading, /There is no folder/);
    assert.equal(await prisma.file.count({ where: { name: { in: ["late.zip", "small.txt"] } } }), 0);
});

test("a file with a session goes to the session's folder, and a repeated request adds nothing", async () => {
    const folder = await newFolder("From session");
    const session = await startSession("note.txt", 4, folder.id);
    const send = () => api("POST", "/uploads", form("file", Buffer.from("note"), "note.txt", { sessionId: session.id }));
    const [one, two] = [await send(), await send()];
    assert.equal(one.body.folderId, folder.id);
    assert.equal(one.body.id, two.body.id);
});

test("uploads work after the files a crash left behind are cleared", async () => {
    fs.mkdirSync("uploads/tmp/old", { recursive: true });
    fs.writeFileSync("uploads/tmp/old/left-over", "x");
    clearTempFiles();
    assert.deepEqual(pendingTempFiles(), []);
    assert.equal((await api("POST", "/uploads", form("file", Buffer.from("x"), "after.txt"))).status, 200);
});

test("the file list ignores filters and sort orders it doesn't know", async () => {
    const { status, body } = await api("GET", "/files?sortBy=password&sortOrder=up&limit=99999&page=-3&folder=x&tags=,");
    assert.equal(status, 200);
    assert.equal(body.pagination.page, 1);
    assert.equal(body.pagination.limit, 200);
});

test("names in any language are kept", async () => {
    const { body } = await api("POST", "/uploads", form("file", Buffer.from("x"), "résumé 日本.txt"));
    assert.equal(body.name, "résumé 日本.txt");
});

test("a duplicate recorded while the original is being deleted keeps its bytes", async () => {
    const folder = await newFolder("Race");
    const data = Buffer.alloc(3000, 9);
    const original = await upload("a.bin", data, folder.id);

    const checking = pause("getMessages");
    const copying = upload("b.bin", data, folder.id);
    await checking.reached;
    const deleting = deleteFileForever(original.id, {});
    checking.release();
    const copy = await copying;
    await deleting;
    assert.ok((await read(copy.id)).equals(data));
});

test("deleting both copies at once removes the shared message", async () => {
    const folder = await newFolder("Both");
    const data = Buffer.alloc(3000, 8);
    const [a, b] = [await upload("a.bin", data, folder.id), await upload("b.bin", data, folder.id)];
    await Promise.all([deleteFileForever(a.id, {}), deleteFileForever(b.id, {})]);
    assert.equal(tg.get(String(folder.telegramId))!.size, 0);
});

test("a file or folder stays when Telegram refuses to delete it", async () => {
    const folder = await newFolder("Refused");
    const file = await upload("keep.txt", Buffer.from("keep"), folder.id);
    const { deleteMessages, invoke } = client as any;
    (client as any).deleteMessages = (client as any).invoke = async () => { throw Object.assign(new Error("MESSAGE_DELETE_FORBIDDEN"), { code: 403 }); };
    try {
        assert.equal((await api("DELETE", `/files/${file.id}?permanent=true`)).status, 500);
        await assert.rejects(deleteFolderForever(folder.id, {}), /FORBIDDEN/);
    } finally {
        Object.assign(client, { deleteMessages, invoke });
    }
    assert.ok((await read(file.id)).equals(Buffer.from("keep")));

    (client as any).invoke = async () => { throw Object.assign(new Error("CHANNEL_PRIVATE"), { code: 400, errorMessage: "CHANNEL_PRIVATE" }); };
    try {
        assert.equal(await deleteFolderForever(folder.id, {}), true, "a channel that is already gone is no obstacle");
    } finally {
        (client as any).invoke = invoke;
    }
    assert.equal(await prisma.folder.count({ where: { id: folder.id } }), 0);
});

test("two programs asking for a folder by name at once get the same one", async () => {
    const ask = (name: string, reuse?: boolean) => api("POST", "/folders", { name, reuse });
    const [one, two] = await Promise.all([ask("Nightly", true), ask(" nightly ", true)]);
    assert.deepEqual([one.status, two.status].sort(), [200, 201]);
    assert.equal(one.body.id, two.body.id);

    assert.equal((await ask("Nightly")).status, 201, "without reuse a second folder is made");
    assert.equal((await ask("Nightly", true)).status, 409);
});

test("an unfinished upload can be found by its checksum", async () => {
    const checksum = "c".repeat(64);
    const { body: session } = await api("POST", "/uploads/sessions", { fileName: "find-me.bin", size: 5, checksum });
    const find = async () => (await api("GET", `/uploads/sessions?unfinished=true&checksum=${checksum}`)).body.map((s: any) => s.id);
    assert.deepEqual(await find(), [session.id]);
    await api("POST", "/uploads", form("file", Buffer.from("12345"), "find-me.bin", { sessionId: session.id }));
    assert.deepEqual(await find(), []);
});

test("an upload whose file was deleted can't bring it back or harm a duplicate", async () => {
    const folder = await newFolder("Back again");
    const data = largeFile(5);
    const session = await startSession("app.zip", data.length, folder.id);
    const [first, second] = partsOf(data);
    await sendPart(session.id, 0, first);
    await sendPart(session.id, 1, second);
    const file = (await api("POST", `/uploads/sessions/${session.id}/verify`)).body;
    await deleteFileForever(file.id, {});

    assert.equal((await api("POST", `/uploads/sessions/${session.id}/verify`)).status, 409);
    assert.equal((await sendPart(session.id, 0, first)).status, 409);
    assert.equal((await api("POST", "/uploads", form("file", Buffer.from("x"), "app.zip", { sessionId: session.id }))).status, 409);
    const unfinished = (await api("GET", "/uploads/sessions?unfinished=true")).body;
    assert.ok(!unfinished.some((s: any) => s.id === session.id));
    assert.equal(await prisma.file.count({ where: { name: "app.zip" } }), 0);

    // The copy shares its messages with the deleted original
    const other = await startSession("one.zip", data.length, folder.id);
    await sendPart(other.id, 0, first);
    await sendPart(other.id, 1, second);
    const original = (await api("POST", `/uploads/sessions/${other.id}/verify`)).body;
    const { telegramMessageId, isChunked, totalChunks, size } = original;
    const parts = await prisma.fileChunk.findMany({ where: { fileId: original.id }, select: { chunkIndex: true, telegramMessageId: true, size: true } });
    const copy = await prisma.file.create({ data: { name: "two.zip", folderId: folder.id, telegramMessageId, isChunked, totalChunks, size, chunks: { create: parts } } });
    await deleteFileForever(original.id, {});
    assert.equal((await api("DELETE", `/uploads/sessions/${other.id}`)).status, 200);
    assert.ok((await read(copy.id)).equals(data));
});
