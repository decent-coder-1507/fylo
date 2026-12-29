// The server keeps copies of its index in Telegram, and an empty server can be rebuilt from them. On a real Postgres.
import "./postgres.ts";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, beforeEach, mock, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { pg, prisma } from "./postgres.ts";

const { install, tg, TOKEN } = await import("./fakes.ts");
const { client } = await install() as { client: any };
const { largeFile, newFolder, read, upload } = await import("./helpers.ts");
const { nextBackup } = await import("../src/modules/vault-index/index-backup.service.ts");
const { env } = await import("../src/config/env.ts");
const app = (await import("../src/app.ts")).default;

const server = app.listen(0, "127.0.0.1");
// Preparing a large vault takes longer than the usual 5 seconds, and a connection closed meanwhile fails the next request
server.keepAliveTimeout = 60_000;
await new Promise((resolve) => server.once("listening", resolve));
after(async () => { server.close(); await pg.close(); });

const HOUR = 60 * 60_000;
let now = Date.now();
/** Only Date is replaced, so the timers of the server and the database go on as usual. */
const passTime = (ms: number) => { now += ms; mock.timers.setTime(now); };
mock.timers.enable({ apis: ["Date"], now });

const saved = () => tg.get("me") ?? tg.set("me", new Map()).get("me")!;
const loseDatabase = async () => { await prisma.file.deleteMany(); await prisma.folder.deleteMany(); await prisma.indexBackup.deleteMany(); };
beforeEach(async () => {
    await loseDatabase();
    saved().clear();
    env.backupPassword = "";
    passTime(2 * HOUR);
});

const api = async (method: string, path: string, body?: object) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/index${path}`, {
        method, headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as any };
};

test("a server with an empty database finds the backup in Telegram and rebuilds the vault from it", async () => {
    const folder = await newFolder("Builds");
    const data = largeFile(2);
    const file = await upload("app.apk", data, folder.id);
    const { status, body } = await api("POST", "/backup");
    assert.deepEqual([status, body.newest.files, body.newest.folders, body.newest.encrypted, body.problem], [200, 1, 1, false, null]);

    await loseDatabase();
    assert.equal((await api("GET", "/backup")).body.newest, null);
    const [backup, ...others] = (await api("GET", "/backups")).body;
    assert.deepEqual([backup.files, backup.encrypted, backup.fromThisDatabase, others.length], [1, false, false, 0]);
    assert.deepEqual((await api("POST", `/backups/${backup.id}/restore`, {})).body.added, { folders: 1, files: 1 });
    assert.ok((await read(file.id)).equals(data));
    assert.deepEqual((await api("POST", `/backups/${backup.id}/restore`, {})).body.added, { folders: 0, files: 0 }, "it can be repeated");

    await api("POST", "/backup");
    assert.deepEqual((await api("GET", "/backups")).body.map((b: any) => b.fromThisDatabase), [true, false], "a copy made since then is told apart");
});

test("with a password the backup can't be read without it", async () => {
    const file = await upload("secret-project.txt", Buffer.from("x"));
    env.backupPassword = "correct horse battery";
    assert.equal((await api("POST", "/backup")).body.newest.encrypted, true);
    const content = [...saved().values()].at(-1)!;
    assert.throws(() => gunzipSync(content));
    assert.ok(!content.includes("secret-project"));

    await loseDatabase();
    env.backupPassword = "";
    const [{ id, encrypted }] = (await api("GET", "/backups")).body;
    assert.equal(encrypted, true);
    const restore = async (password?: string) => (await api("POST", `/backups/${id}/restore`, { password })).body;
    assert.equal((await restore()).code, "PASSWORD_NEEDED");
    assert.equal((await restore("incorrect horse")).code, "WRONG_PASSWORD");
    assert.equal(await prisma.file.count(), 0);
    assert.equal((await restore(" correct horse battery ")).added.files, 1);
    assert.equal((await prisma.file.findFirstOrThrow()).id, file.id);

    await loseDatabase();
    env.backupPassword = "correct horse battery";
    assert.equal((await restore()).added.files, 1, "the server's own password is tried first");
});

test("a backup follows a change, but not more than one an hour", async () => {
    assert.equal(await nextBackup(), "idle");
    assert.equal(saved().size, 0, "an empty vault is not backed up");

    const folder = await newFolder("Daily");
    const file = await upload("a.txt", Buffer.from("a"), folder.id);
    assert.equal(await nextBackup(), "idle");
    assert.equal(saved().size, 1);
    passTime(2 * HOUR);
    assert.equal(await nextBackup(), "idle");
    assert.equal(saved().size, 1, "without a change there is no new backup");

    await prisma.file.update({ where: { id: file.id }, data: { name: "b.txt" } });
    assert.equal(await nextBackup(), "idle");
    passTime(1000);
    await prisma.file.update({ where: { id: file.id }, data: { name: "c.txt" } });
    passTime(HOUR / 2);
    assert.equal(await nextBackup(), "waiting");
    const names = async () => (await prisma.indexBackup.findMany()).length;
    assert.equal(await names(), 1, "one a day is kept");
    passTime(HOUR);
    assert.equal(await nextBackup(), "idle");
    const index = JSON.parse(gunzipSync([...saved().values()].at(-1)!).toString());
    assert.deepEqual(index.files.map((f: any) => f.name), ["c.txt"]);
});

test("the last backup of each of seven days is kept, and nothing else in Saved Messages is deleted", async () => {
    const other = await upload("my own file.txt", Buffer.from("mine"));
    await api("POST", "/backup");
    // Made by an earlier server, so this database doesn't know it
    await prisma.indexBackup.deleteMany();
    for (let day = 0; day < 9; day++) {
        for (let i = 0; i < 2; i++) await api("POST", "/backup");
        passTime(24 * HOUR);
    }
    assert.equal(await prisma.indexBackup.count(), 7);
    assert.equal(saved().size, 1 + 1 + 7, "the user's file, the unknown backup, and one a day");

    // A record that points at the wrong message must not cost the user that message
    await prisma.indexBackup.updateMany({ data: { telegramMessageId: other.telegramMessageId, createdAt: new Date(0) } });
    await api("POST", "/backup");
    await api("POST", "/backup");
    assert.ok((await read(other.id)).equals(Buffer.from("mine")));
});

test("a backup that Telegram stored wrong is reported, and the earlier one stays", async () => {
    await upload("a.txt", Buffer.from("a"));
    await api("POST", "/backup");
    const { sendFile } = client;
    client.sendFile = async (peer: any, options: any) => {
        const message = await sendFile(peer, options);
        saved().set(message.id, Buffer.from("damaged"));
        return message;
    };
    try {
        assert.equal((await api("POST", "/backup")).status, 500);
    } finally {
        client.sendFile = sendFile;
    }
    const { newest, problem } = (await api("GET", "/backup")).body;
    assert.match(problem, /did not store the backup/);
    assert.equal(newest.files, 1);
    await api("POST", "/backup");
    assert.equal((await api("GET", "/backup")).body.problem, null);
});

test("only backups can be restored, and an empty vault has nothing to back up", async () => {
    assert.equal((await api("POST", "/backup")).status, 409);
    assert.equal((await api("GET", "/backup")).body.problem, null);
    const file = await upload("notes.txt", Buffer.from("not a backup"));
    assert.equal((await api("POST", `/backups/${file.telegramMessageId}/restore`, {})).status, 404);
    assert.equal((await api("POST", "/backups/999/restore", {})).status, 404);
    for (const id of ["0", "-1", "abc", "1.5"]) assert.equal((await api("POST", `/backups/${id}/restore`, {})).status, 400);
    assert.equal((await api("POST", "/backups/1/restore", { password: 5 })).status, 400);
});

test("a large vault is restored in batches, completely", async () => {
    const folder = await newFolder("Large");
    const ids = Array.from({ length: 1200 }, (_, i) => `file-${String(i).padStart(4, "0")}`);
    await prisma.file.createMany({ data: ids.map((id, i) => ({ id, name: `${i}.bin`, folderId: folder.id, telegramMessageId: i + 1, isChunked: true, totalChunks: 6 })) });
    const parts = ids.flatMap((fileId, i) => Array.from({ length: 6 }, (_, chunkIndex) => ({ fileId, chunkIndex, telegramMessageId: i * 6 + chunkIndex + 1, size: 10 })));
    await prisma.fileChunk.createMany({ data: parts });
    const index = (await api("GET", "")).body;

    await loseDatabase();
    index.files.push(index.files[0]);
    assert.deepEqual((await api("POST", "", index)).body.added, { folders: 1, files: 1200 });
    assert.equal(await prisma.fileChunk.count(), parts.length);
    const { exportedAt, files, ...rest } = (await api("GET", "")).body;
    assert.deepEqual(files, index.files.slice(0, -1));
    assert.deepEqual(rest.folders, index.folders);
});
