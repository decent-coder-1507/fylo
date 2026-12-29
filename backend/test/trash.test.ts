// Deleting moves things to the trash: nothing shows them any more, and everything can come back. On a real Postgres.
import "./postgres.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import { after, beforeEach, test } from "node:test";
import { pg, prisma } from "./postgres.ts";

const { install, tg, TOKEN } = await import("./fakes.ts");
const { client } = await install() as { client: any };
const { largeFile, newFolder, read, upload } = await import("./helpers.ts");
const { emptyExpired } = await import("../src/modules/trash/trash.service.ts");
const { nextPreview } = await import("../src/modules/jobs/worker.ts");
const { env } = await import("../src/config/env.ts");
const { globalStorageProvider } = await import("../src/modules/storage/storage.factory.ts");
const app = (await import("../src/app.ts")).default;

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
after(async () => { server.close(); await pg.close(); });
beforeEach(async () => { await prisma.file.deleteMany(); await prisma.folder.deleteMany(); });

const api = async (method: string, path: string, body?: object) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, {
        method, headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text as any };
};
const trash = async () => (await api("GET", "/trash")).body;
const messagesIn = (folder: any) => tg.get(String(folder.telegramId))?.size ?? 0;
const age = (days: number) => new Date(Date.now() - days * 86_400_000);

test("a file in the trash is nowhere else, and comes back as it was", async () => {
    const folder = await newFolder("Builds");
    const data = largeFile(1);
    const file = await upload("app/release.apk", data, folder.id);
    await upload("app/notes.txt", Buffer.from("notes"), folder.id);
    await prisma.file.update({ where: { id: file.id }, data: { projectName: "shop", tags: ["beta"] } });
    const link = (await api("POST", "/share", { fileId: file.id })).body;

    /** Everything that could show the file */
    const sightings = async () => {
        const get = async (path: string) => (await api("GET", path)).body;
        const names = (files: any[]) => files.filter((f) => f.id === file.id).length;
        return {
            page: (await api("GET", `/files/${file.id}`)).status,
            download: (await api("GET", `/files/${file.id}/download`)).status,
            downloadLink: (await api("POST", `/files/${file.id}/download-link`)).status,
            preview: (await api("GET", `/files/${file.id}/preview`)).status,
            rename: (await api("PATCH", `/files/${file.id}`, { path: "app/release.apk" })).status,
            newLink: (await api("POST", "/share", { fileId: file.id })).status,
            sharedPage: (await api("GET", `/share/${link.token}`)).status,
            sharedDownload: (await api("GET", `/share/${link.token}/download`)).status,
            list: names((await get("/files")).files),
            wholeFolder: names((await get(`/folders/${folder.id}`)).files),
            entries: names((await get(`/folders/${folder.id}/entries?path=app/`)).items),
            folderEntry: (await get(`/folders/${folder.id}/entries`)).folders[0].fileCount,
            folderCount: (await get("/folders"))[0]._count.files,
            folderTotals: (await get(`/folders/${folder.id}?files=false`)).fileCount,
            search: names((await get("/files/search?query=release")).files),
            home: names((await get("/overview")).recentFiles),
            totals: (await get("/overview")).totals.files,
            projects: (await get("/artifacts/projects")).length,
            projectFiles: (await get("/artifacts/projects/shop/versions")).length,
            tags: (await get("/artifacts/tags")).length,
        };
    };
    const before = await sightings();
    assert.ok(Object.values(before).every((value) => value !== 0 && value !== 404), JSON.stringify(before));

    assert.equal((await api("DELETE", `/files/${file.id}`)).status, 200);
    const hidden = await sightings();
    for (const [place, value] of Object.entries(hidden)) {
        const rest = { folderEntry: 1, folderCount: 1, folderTotals: 1, totals: 1 }[place] ?? 0;
        assert.ok(value === 404 || value === rest, `${place} still shows the file: ${value}`);
    }
    assert.equal((await api("DELETE", `/files/${file.id}`)).status, 404);
    assert.equal(messagesIn(folder), 3, "its content stays in Telegram");
    const listed = await trash();
    assert.deepEqual([listed.days, listed.totalFiles, listed.files[0].id, listed.files[0].path, listed.files[0].folder.name], [30, 1, file.id, "app/release.apk", "Builds"]);

    assert.deepEqual((await api("POST", "/trash/restore", { files: [file.id] })).body.files, [{ id: file.id, name: "app/release.apk" }]);
    assert.deepEqual(await sightings(), before);
    assert.ok((await read(file.id)).equals(data));
    assert.equal((await trash()).totalFiles, 0);
});

test("a restored file gets a free name if its own was taken", async () => {
    const folder = await newFolder("Versions");
    const old = [];
    for (let i = 0; i < 2; i++) {
        old.push(await upload("v1.2/app", Buffer.from(`version ${i}`), folder.id));
        await api("DELETE", `/files/${old[i].id}`);
    }
    await upload("v1.2/app", Buffer.from("current"), folder.id);
    const { files } = (await api("POST", "/trash/restore", { files: old.map((f) => f.id) })).body;
    assert.deepEqual(files.map((f: any) => [f.name, f.oldName]), [["v1.2/app (2)", "v1.2/app"], ["v1.2/app (3)", "v1.2/app"]]);

    const page = await upload("a.txt", Buffer.from("1"), folder.id);
    await api("DELETE", `/files/${page.id}`);
    await upload("a.txt", Buffer.from("2"), folder.id);
    assert.equal((await api("POST", "/trash/restore", { files: [page.id] })).body.files[0].name, "a (2).txt");
});

test("a folder goes into the trash and comes back with the files that were in it", async () => {
    const folder = await newFolder("Nightly");
    const [kept, deletedBefore] = [await upload("kept.txt", Buffer.from("kept"), folder.id), await upload("before.txt", Buffer.from("before"), folder.id)];
    await api("DELETE", `/files/${deletedBefore.id}`);
    assert.equal((await api("DELETE", `/folders/${folder.id}`)).status, 200);

    assert.equal((await api("GET", `/folders/${folder.id}`)).status, 404);
    assert.equal((await api("DELETE", `/folders/${folder.id}`)).status, 404);
    assert.equal((await api("PATCH", `/folders/${folder.id}`, { name: "x" })).status, 404);
    assert.equal((await api("GET", `/files/${kept.id}`)).status, 404);
    await assert.rejects(upload("late.txt", Buffer.from("late"), folder.id), /There is no folder/);
    const listed = await trash();
    assert.deepEqual(listed.folders.map((f: any) => [f.name, f.fileCount, f.bytes]), [["Nightly", 2, 10]]);
    assert.deepEqual(listed.files, [], "its files are part of the folder's entry");

    assert.equal((await api("POST", "/folders", { name: "nightly", reuse: true })).status, 201, "a new folder can have the name");
    assert.equal((await api("POST", "/trash/restore", { files: [deletedBefore.id] })).body.code, "FOLDER_IN_TRASH");

    const { folders } = (await api("POST", "/trash/restore", { folders: [folder.id] })).body;
    assert.deepEqual(folders, [{ id: folder.id, name: "Nightly (2)", oldName: "Nightly" }]);
    assert.equal((await api("POST", "/folders", { name: "nightly", reuse: true })).status, 200, "a name still means one folder");
    assert.deepEqual((await api("POST", "/trash/restore", { folders: [folder.id] })).body.folders, [], "it is no longer in the trash");
    assert.ok((await read(kept.id)).equals(Buffer.from("kept")));
    assert.deepEqual((await trash()).files.map((f: any) => f.id), [deletedBefore.id], "what was deleted earlier stays in the trash");
});

test("deleting for good removes a file's own messages, and only touches the trash", async () => {
    const folder = await newFolder("For good");
    const data = Buffer.alloc(3000, 4);
    const [original, copy, live] = [await upload("a.bin", data, folder.id), await upload("b.bin", data, folder.id), await upload("live.txt", Buffer.from("live"), folder.id)];
    assert.equal(messagesIn(folder), 2, "both copies share a message");
    await api("POST", "/trash", { files: [original.id] });

    const first = await api("POST", "/trash/delete", { files: [original.id, live.id, "unknown"], folders: [folder.id] });
    assert.deepEqual(first.body, { deleted: 1, failed: 0 });
    assert.ok((await read(copy.id)).equals(data), "the copy still needs the message");
    assert.ok((await read(live.id)).equals(Buffer.from("live")));

    assert.equal((await api("DELETE", `/files/${copy.id}?permanent=true`)).status, 200);
    assert.equal(messagesIn(folder), 1);
    assert.equal((await api("DELETE", `/files/${copy.id}?permanent=true`)).status, 404);
    assert.equal((await trash()).totalFiles, 0);
});

test("uploading what is in the trash uses its messages, which stay when the trash is emptied", async () => {
    const folder = await newFolder("Again");
    const data = largeFile(7);
    const first = await upload("a.bin", data, folder.id);
    await api("DELETE", `/files/${first.id}`);
    const second = await upload("a.bin", data, folder.id);
    assert.deepEqual((await api("DELETE", "/trash")).body, { deleted: 1, failed: 0 });
    assert.ok((await read(second.id)).equals(data));
});

test("emptying the trash deletes everything in it, and reports what Telegram refuses", async () => {
    const [folder, other] = [await newFolder("Stays"), await newFolder("Goes")];
    const [loose, inFolder] = [await upload("loose.txt", Buffer.from("a")), await upload("in-folder.txt", Buffer.from("b"), folder.id)];
    await upload("with-it.txt", Buffer.from("c"), other.id);
    await api("POST", "/trash", { files: [loose.id, inFolder.id] });
    await api("DELETE", `/folders/${other.id}`);

    const { deleteMessages } = client;
    client.deleteMessages = async (peer: any, ...rest: any[]) => {
        if (peer === "me") throw Object.assign(new Error("MESSAGE_DELETE_FORBIDDEN"), { code: 403 });
        return deleteMessages(peer, ...rest);
    };
    try {
        assert.deepEqual((await api("DELETE", "/trash")).body, { deleted: 2, failed: 1, reason: "MESSAGE_DELETE_FORBIDDEN" });
    } finally {
        client.deleteMessages = deleteMessages;
    }
    assert.deepEqual((await trash()).files.map((f: any) => f.id), [loose.id]);
    assert.deepEqual((await api("DELETE", "/trash")).body, { deleted: 1, failed: 0 });
    assert.deepEqual([await prisma.file.count(), await prisma.folder.count()], [0, 1]);
});

test("only what has been in the trash long enough is deleted by itself", async () => {
    const [folder, recent] = [await newFolder("Old"), await newFolder("Recent")];
    const [old, young, live] = [await upload("old.txt", Buffer.from("old")), await upload("young.txt", Buffer.from("young")), await upload("live.txt", Buffer.from("live"))];
    assert.equal(await emptyExpired(), "idle", "with an empty trash there is nothing to wait for");
    await api("POST", "/trash", { files: [old.id, young.id] });
    for (const { id } of [folder, recent]) await api("DELETE", `/folders/${id}`);
    await prisma.file.update({ where: { id: old.id }, data: { deletedAt: age(env.trashDays + 1) } });
    await prisma.file.update({ where: { id: young.id }, data: { deletedAt: age(env.trashDays - 1) } });
    await prisma.folder.update({ where: { id: folder.id }, data: { deletedAt: age(env.trashDays + 1) } });

    client.isUserAuthorized = async () => false;
    assert.equal(await emptyExpired(), "waiting");
    assert.equal(await prisma.file.count(), 3, "nothing is deleted while Telegram can't be reached");
    client.isUserAuthorized = async () => true;

    assert.equal(await emptyExpired(), "waiting");
    assert.deepEqual((await prisma.file.findMany({ orderBy: { name: "asc" } })).map((f) => f.id), [live.id, young.id]);
    assert.deepEqual((await prisma.folder.findMany()).map((f) => f.id), [recent.id]);
});

test("a file restored while the trash is being emptied is safe", async () => {
    const files = [await upload("first.txt", Buffer.from("first")), await upload("second.txt", Buffer.from("second"))];
    await api("POST", "/trash", { files: files.map((f) => f.id) });
    const { deleteMessages } = client;
    let restored: string | undefined;
    client.deleteMessages = async (...args: any[]) => {
        client.deleteMessages = deleteMessages;
        // Whichever is deleted first, the other one is restored now
        restored = (await prisma.file.findMany({ orderBy: { deletedAt: "asc" } })).find((f) => f.telegramMessageId !== args[1][0])!.id;
        await prisma.file.update({ where: { id: restored }, data: { deletedAt: null } });
        return deleteMessages(...args);
    };
    assert.deepEqual((await api("DELETE", "/trash")).body, { deleted: 1, failed: 0 });
    assert.deepEqual((await prisma.file.findMany()).map((f) => f.id), [restored]);
    assert.ok((await read(restored!)).length > 0);
});

test("no preview is made and no text is sent to an AI service for files in the trash", async () => {
    const file = await upload("photo.png", Buffer.from("not really a picture"));
    await api("DELETE", `/files/${file.id}`);
    assert.equal(await nextPreview(), "idle");
    assert.equal((await prisma.filePreview.findUniqueOrThrow({ where: { fileId: file.id } })).attempts, 0);
    await api("POST", "/trash/restore", { files: [file.id] });
    assert.equal(await nextPreview(), "worked");
});

test("an index brings the trash back as trash, with its full time", async () => {
    const folder = await newFolder("Indexed");
    const [inFolder, loose] = [await upload("in-folder.txt", Buffer.from("a"), folder.id), await upload("loose.txt", Buffer.from("b"))];
    await api("POST", "/trash", { files: [loose.id] });
    await api("DELETE", `/folders/${folder.id}`);
    await prisma.file.updateMany({ data: { deletedAt: age(100) } });
    await prisma.folder.updateMany({ data: { deletedAt: age(100) } });
    const index = (await api("GET", "/index")).body;
    await prisma.file.deleteMany();
    await prisma.folder.deleteMany();

    await api("POST", "/index", index);
    assert.equal(await emptyExpired(), "waiting");
    const listed = await trash();
    assert.deepEqual([listed.folders[0].id, listed.folders[0].fileCount, listed.files.map((f: any) => f.id)], [folder.id, 1, [loose.id]]);
    await api("POST", "/trash/restore", { folders: [folder.id] });
    assert.ok((await read(inFolder.id)).equals(Buffer.from("a")));
});

test("a file that an index adds to a folder in the trash comes back with the folder", async () => {
    const folder = await newFolder("Binned");
    const file = await upload("kept.txt", Buffer.from("a"), folder.id);
    const index = (await api("GET", "/index")).body;
    await prisma.file.deleteMany();
    await api("DELETE", `/folders/${folder.id}`);

    assert.equal((await api("POST", "/index", index)).body.added.files, 1);
    assert.equal((await api("GET", `/files/${file.id}`)).status, 404, "it doesn't look safe while its folder can be deleted");
    await api("POST", "/trash/restore", { folders: [folder.id] });
    assert.ok((await read(file.id)).equals(Buffer.from("a")));
});

test("files that an index adds are where their folder is, although the index says otherwise", async () => {
    const folder = await newFolder("Restored since");
    const files = await Promise.all(["first.txt", "second.txt", "own.txt"].map((name) => upload(name, Buffer.from(name), folder.id)));
    await api("DELETE", `/files/${files[2].id}`);
    await api("DELETE", `/folders/${folder.id}`);
    const index = (await api("GET", "/index")).body;
    await prisma.file.deleteMany();

    // As when an import is interrupted, the folder is restored, and the import is started again
    await api("POST", "/index", { ...index, files: index.files.filter((f: any) => f.id === files[0].id) });
    await api("POST", "/trash/restore", { folders: [folder.id] });
    await api("POST", "/index", index);
    assert.deepEqual((await api("GET", `/folders/${folder.id}`)).body.files.map((f: any) => f.name).sort(), ["first.txt", "second.txt"]);
    assert.deepEqual((await trash()).files.map((f: any) => f.id), [files[2].id], "what was deleted by itself is still in the trash");
});

test("a folder can be restored while an index is adding its files", async () => {
    const folder = await newFolder("Busy");
    for (const name of ["a.txt", "b.txt"]) await upload(name, Buffer.from(name), folder.id);
    await api("DELETE", `/folders/${folder.id}`);
    const index = (await api("GET", "/index")).body;
    await prisma.file.deleteMany();
    await prisma.folder.deleteMany();

    const imported = api("POST", "/index", index);
    while (!(await trash()).folders.length) await new Promise((resolve) => setTimeout(resolve, 1));
    await api("POST", "/trash/restore", { folders: [folder.id] });
    assert.equal((await imported).body.added.files, 2);
    assert.equal((await api("GET", `/folders/${folder.id}`)).body.files.length, 2);
    assert.deepEqual((await trash()).files, []);
});

test("an older index says how many of its files are no longer in Telegram", async () => {
    const [gone, lost] = [await upload("gone.txt", Buffer.from("gone")), await upload("lost.txt", Buffer.from("lost"))];
    const index = (await api("GET", "/index")).body;
    await api("DELETE", `/files/${gone.id}?permanent=true`);
    await prisma.file.delete({ where: { id: lost.id } });
    const { added, missing } = (await api("POST", "/index", index)).body;
    assert.deepEqual([added.files, missing], [2, 1]);
});

test("a file can be deleted for good from the trash by its ID", async () => {
    const file = await upload("secret.txt", Buffer.from("secret"));
    const before = tg.get("me")!.size;
    await api("DELETE", `/files/${file.id}`);
    assert.equal((await api("DELETE", `/files/${file.id}?permanent=true`)).status, 200);
    assert.equal(tg.get("me")!.size, before - 1);
    assert.equal((await api("DELETE", `/files/${file.id}?permanent=true`)).status, 404);
});

test("what Telegram has deleted can't be restored, even if the server stops right then", async () => {
    const folder = await newFolder("Pictures");
    const file = await upload("a.txt", Buffer.from("a"), folder.id);
    fs.mkdirSync("uploads", { recursive: true });
    fs.writeFileSync("uploads/thumb.webp", "image");
    const images = { status: "COMPLETED" as const, thumbnailUrl: "uploads/thumb.webp" };
    await prisma.filePreview.upsert({ where: { fileId: file.id }, create: { fileId: file.id, ...images }, update: images });
    const thumbnail = async () => (await api("GET", `/files/${file.id}/preview/thumbnail`)).status;
    assert.equal(await thumbnail(), 200);
    await api("DELETE", `/folders/${folder.id}`);
    assert.equal(await thumbnail(), 404, "the trash shows no pictures");

    // The images go last, so stopping there leaves nothing that looks as if it could be restored
    const original = globalStorageProvider.delete;
    let left = -1;
    globalStorageProvider.delete = async (url: string) => { left = await prisma.folder.count(); return original.call(globalStorageProvider, url); };
    try {
        assert.deepEqual((await api("DELETE", "/trash")).body, { deleted: 1, failed: 0 });
    } finally {
        globalStorageProvider.delete = original;
    }
    assert.deepEqual([left, fs.existsSync("uploads/thumb.webp")], [0, false]);
});

test("many files are restored at once, and two with one name both stay", async () => {
    const folder = await newFolder("Twins");
    const first = await upload("a.txt", Buffer.from("1"), folder.id);
    await api("POST", "/trash", { files: [first.id] });
    const second = await upload("a.txt", Buffer.from("2"), folder.id);
    const other = await upload("b.txt", Buffer.from("3"));
    await api("POST", "/trash", { files: [second.id, other.id] });

    const { body } = await api("POST", "/trash/restore", { files: [first.id, second.id, other.id] });
    assert.deepEqual(body.files.map((file: any) => file.name).sort(), ["a (2).txt", "a.txt", "b.txt"]);
    assert.ok((await read(first.id)).equals(Buffer.from("1")));
    assert.ok((await read(second.id)).equals(Buffer.from("2")));
});

test("the trash is listed in pages, and refuses what is not a list of IDs", async () => {
    await prisma.file.createMany({ data: Array.from({ length: 5 }, (_, i) => ({ name: `${i}.txt`, telegramMessageId: i + 1, deletedAt: age(i) })) });
    const names: string[] = [];
    for (let page: number | null = 1; page;) {
        const { body } = await api("GET", `/trash?limit=2&page=${page}`);
        names.push(...body.files.map((f: any) => f.name));
        page = body.nextPage;
    }
    assert.deepEqual(names, ["0.txt", "1.txt", "2.txt", "3.txt", "4.txt"]);
    for (const files of ["x", [1], Array(1001).fill("x"), { length: 1 }]) {
        for (const path of ["/trash", "/trash/restore", "/trash/delete"]) assert.equal((await api("POST", path, { files })).status, 400);
    }
});
