// What a sync may and may not remove from the vault.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import zlib from "node:zlib";
import { createVault, packedAs } from "./vault.ts";

const vault = await createVault();
after(() => vault.close());
beforeEach(() => vault.reset());

const daysAgo = (days: number) => ({ createdAt: new Date(Date.now() - days * 86_400_000).toISOString() });
const linkTo = (target: string, link: string) => fs.symlinkSync(target, link, "junction");

test("a failed upload stops all deletions", async () => {
    await vault.store(vault.folder("App"), "app.old.js", "code");
    vault.refuseUpload = (name) => name === "app.new.js";
    const { code, result, log } = await vault.run("sync", vault.local({ "app.new.js": "new code", "b.js": "b" }), "--name", "App", "--delete", "--yes");
    assert.equal(code, 1);
    assert.deepEqual(vault.names(), ["app.old.js", "b.js"]);
    assert.deepEqual(result.deleted, []);
    assert.deepEqual(result.obsolete.map((file: any) => file.file), ["app.old.js"]);
    assert.match(log, /nothing was deleted/i);
});

test("a link that is skipped stops all deletions, unless it is left out on purpose", async () => {
    const folder = vault.folder("Links");
    const linked = await vault.store(folder, "current/app.js", "stored when links were still followed");
    await vault.store(folder, "gone.txt", "gone");
    const dir = vault.local({ "a.txt": "a" });
    linkTo(vault.local({ "app.js": "outside" }), path.join(dir, "current"));

    const first = await vault.run("sync", dir, "--name", "Links", "--delete", "--yes");
    assert.equal(first.code, 1);
    assert.deepEqual(vault.names(), ["a.txt", "current/app.js", "gone.txt"]);

    const second = await vault.run("sync", dir, "--name", "Links", "--delete", "--yes", "--exclude", "current");
    assert.equal(second.code, 0);
    assert.deepEqual(vault.names(), ["a.txt", "current/app.js"]);
    assert.equal(vault.files.find((file) => file.id === linked.id)?.data, linked.data);
});

test("--delete is refused when there are no local files", async () => {
    await vault.store(vault.folder("Site"), "index.html", "hello");
    for (const files of [{}, { ".env": "SECRET=1" }] as Record<string, string>[]) {
        const { code, result } = await vault.run("sync", vault.local(files), "--name", "Site", "--delete", "--yes");
        assert.equal(code, 1);
        assert.match(result.error, /no files/);
        assert.deepEqual(vault.names(), ["index.html"]);
    }
});

test("--max-delete stops before anything is changed", async () => {
    const folder = vault.folder("Limit");
    for (const name of ["1.txt", "2.txt", "3.txt"]) await vault.store(folder, name, name);
    const dir = vault.local({ "new.txt": "new" });

    const refused = await vault.run("sync", dir, "--name", "Limit", "--delete", "--yes", "--max-delete", "2");
    assert.equal(refused.code, 1);
    assert.match(refused.result.error, /3 file/);
    assert.deepEqual(vault.names(), ["1.txt", "2.txt", "3.txt"]);

    assert.equal((await vault.run("sync", dir, "--name", "Limit", "--delete", "--yes", "--max-delete", "3")).code, 0);
    assert.deepEqual(vault.names(), ["new.txt"]);
});

test("--delete needs --name or --folder, because many projects have a folder called dist", async () => {
    const dir = path.join(vault.local({ "dist/mine.js": "mine" }), "dist");
    await vault.store(vault.folder("dist"), "theirs.js", "theirs");
    const { code, result } = await vault.run("sync", dir, "--delete", "--yes");
    assert.equal(code, 1);
    assert.match(result.error, /--name/);
    assert.deepEqual(vault.names(), ["theirs.js"]);
});

test("a sync removes only the copy it replaces, and with --keep-versions not even that", async () => {
    const folder = vault.folder("Releases");
    const [oldest, newest] = [await vault.store(folder, "app.zip", "1.0", daysAgo(2)), await vault.store(folder, "app.zip", "1.1", daysAgo(1))];
    const dir = vault.local({ "app.zip": "1.2" });

    assert.equal((await vault.run("sync", dir, "--name", "Releases", "--keep-versions")).code, 0);
    assert.deepEqual(vault.files.map((file) => file.data.toString()), ["1.0", "1.1", "1.2"]);

    vault.files = [oldest, newest];
    assert.equal((await vault.run("sync", dir, "--name", "Releases")).code, 0);
    assert.deepEqual(vault.files.map((file) => file.data.toString()), ["1.0", "1.2"]);
});

test("the stored copy stays when the server received something else", async () => {
    const stored = await vault.store(vault.folder("Damaged"), "a.txt", "good");
    vault.transfer = () => Buffer.alloc(0);
    const { code, result } = await vault.run("sync", vault.local({ "a.txt": "better" }), "--name", "Damaged");
    assert.equal(code, 1);
    assert.equal(result.failed[0].file, "a.txt");
    assert.deepEqual(vault.files, [stored]);
});

test("a small file that is emptied during the upload is stored as it was read", async () => {
    await vault.store(vault.folder("Live"), "data.json", "old");
    const dir = vault.local({ "data.json": "complete" });
    vault.onSession = () => fs.writeFileSync(path.join(dir, "data.json"), "");
    assert.equal((await vault.run("sync", dir, "--name", "Live")).code, 0);
    assert.deepEqual(vault.contents(), { "data.json": "complete" });
});

test("a file and its archive stay apart when an older version stored the file as .gz", async () => {
    const folder = vault.folder("Packed");
    await vault.store(folder, "notes.txt.gz", zlib.gzipSync("notes"), await packedAs("notes.txt", "notes"));
    const archive = zlib.gzipSync("an archive of your own");
    const dir = vault.local({ "notes.txt": "notes", "notes.txt.gz": archive });

    const { code, result } = await vault.run("sync", dir, "--name", "Packed");
    assert.equal(code, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(vault.files.map((file) => file.data), [zlib.gzipSync("notes"), archive]);
});

test("names with a backslash stay apart from names in a folder", { skip: process.platform === "win32" }, async () => {
    const dir = vault.local({ "a\\b.txt": "backslash", "a/b.txt": "folder" });
    assert.equal((await vault.run("sync", dir, "--name", "Slashes")).code, 0);
    assert.equal((await vault.run("sync", dir, "--name", "Slashes")).result.skipped, 2);
    assert.deepEqual(vault.contents(), { "a\\b.txt": "backslash", "a/b.txt": "folder" });
});

test("a large file that changes back is sent again, because its first parts were deleted", async () => {
    vault.folder("Back");
    const [first, second] = [Buffer.alloc(11 * 1024 * 1024, "1"), Buffer.alloc(11 * 1024 * 1024, "2")];
    const dir = vault.local({});
    for (const content of [first, second, first]) {
        fs.writeFileSync(path.join(dir, "disk.img"), content);
        assert.equal((await vault.run("sync", dir, "--name", "Back")).code, 0);
        assert.equal(vault.files.length, 1);
        assert.ok(vault.files[0].data.equals(content));
    }
});

test("a large file continues only from parts that hold the same content", async () => {
    const folder = vault.folder("Resume");
    const content = Buffer.alloc(21 * 1024 * 1024, "a");
    const dir = vault.local({ "disk.img": content });
    const file = path.join(dir, "disk.img");

    // The file changes after the first part, so that part belongs to other content than the upload says
    vault.onSession = () => fs.writeFileSync(file, Buffer.alloc(content.length, "b"));
    assert.equal((await vault.run("sync", dir, "--name", "Resume")).code, 1);
    assert.equal(vault.files.length, 0);

    vault.onSession = () => {};
    fs.writeFileSync(file, content);
    assert.equal((await vault.run("sync", dir, "--folder", folder.id)).code, 0);
    assert.ok(vault.files[0].data.equals(content));
});
