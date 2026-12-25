import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import zlib from "node:zlib";
import { createVault, packedAs } from "./vault.ts";

const vault = await createVault();
after(() => vault.close());
beforeEach(() => {
    vault.folders.length = 0;
    vault.files.length = 0;
    vault.onChunk = () => {};
    vault.refuseUpload = () => false;
});
const target = (name: string) => path.join(vault.root, name);

test("sync uploads what is new and then has nothing to do", async () => {
    const dir = vault.local({ "a.txt": "a", "sub/b.txt": "b", "large.big": "0123456789" });
    assert.equal((await vault.run("sync", dir, "--name", "New")).code, 0);
    assert.deepEqual(vault.names(), ["a.txt", "large.big", "sub/b.txt"]);
    assert.equal((await vault.run("sync", dir, "--name", "New")).result.skipped, 3);
});

test("sync keeps an archive that has the name of a local file plus .gz or .zip", async () => {
    const folder = vault.folder("Data");
    const archive = zlib.gzipSync("rows");
    await vault.store(folder, "data.csv.gz", archive);
    await vault.store(folder, "data.csv.zip", "zip");
    const dir = vault.local({ "data.csv": "rows", "data.csv.gz": archive });

    assert.equal((await vault.run("sync", dir, "--name", "Data")).code, 0);
    assert.deepEqual(vault.names(), ["data.csv", "data.csv.gz", "data.csv.zip"]);
});

test("sync recognises a text file that an older version stored as .gz", async () => {
    const folder = vault.folder("Old");
    await vault.store(folder, "notes.txt.gz", zlib.gzipSync("notes"), await packedAs("notes.txt", "notes"));
    const { result } = await vault.run("sync", vault.local({ "notes.txt": "notes" }), "--name", "Old");
    assert.equal(result.skipped, 1);
    assert.deepEqual(vault.names(), ["notes.txt.gz"]);
});

test("sync --delete without recursion leaves files in subfolders alone", async () => {
    const folder = vault.folder("Flat");
    await vault.store(folder, "sub/x.txt", "x");
    await vault.store(folder, "obsolete.txt", "old");
    const dir = vault.local({ "top.txt": "top", "sub/x.txt": "x" });

    assert.equal((await vault.run("sync", dir, "--name", "Flat", "--no-recursive", "--delete", "--yes")).code, 0);
    assert.deepEqual(vault.names(), ["sub/x.txt", "top.txt"]);
});

test("sync refuses to choose between two folders with one name", async () => {
    await vault.store(vault.folder("Photos"), "one.txt", "1");
    await vault.store(vault.folder("photos"), "two.txt", "2");
    const { code, log } = await vault.run("sync", vault.local({ "new.txt": "n" }), "--name", "Photos", "--delete", "--yes");
    assert.equal(code, 1);
    assert.match(log, /Several folders are named/);
    assert.deepEqual(vault.names(), ["one.txt", "two.txt"]);
});

test("a large file that changes during the upload is refused, and the stored version is kept", async () => {
    const folder = vault.folder("Live");
    const stored = await vault.store(folder, "db.big", "previous version");
    const dir = vault.local({ "db.big": "AAAAAAAAAA" });

    for (const changed of ["AAAAABBBBB", "AAAAAA"]) {
        fs.writeFileSync(path.join(dir, "db.big"), "AAAAAAAAAA");
        vault.onChunk = (index) => { if (index === 0) fs.writeFileSync(path.join(dir, "db.big"), changed); };
        const { code, result } = await vault.run("sync", dir, "--name", "Live");
        assert.equal(code, 1);
        assert.match(result.failed[0].error, /changed while it was being uploaded/);
        assert.deepEqual(vault.files, [stored]);
    }
});

test("sync reports a failed upload and exits with 1", async () => {
    vault.refuseUpload = (name) => name === "bad.txt";
    const { code, result } = await vault.run("sync", vault.local({ "bad.txt": "b", "good.txt": "g" }), "--name", "Mixed");
    assert.equal(code, 1);
    assert.deepEqual(result.failed.map((f: any) => f.file), ["bad.txt"]);
    assert.deepEqual(vault.names(), ["good.txt"]);
});

test("restore writes the newest version, even if an older one was stored as .gz", async () => {
    const folder = vault.folder("Notes");
    await vault.store(folder, "notes.txt.gz", zlib.gzipSync("old"), { ...await packedAs("notes.txt", "old"), createdAt: "2026-01-01T00:00:00Z" });
    await vault.store(folder, "notes.txt", "new", { createdAt: "2026-06-01T00:00:00Z" });
    await vault.store(folder, "plan.md.gz", zlib.gzipSync("# Plan"), await packedAs("plan.md", "# Plan"));

    for (const flags of [[], ["--overwrite"]]) {
        const { code, result } = await vault.run("restore", target("notes"), "--name", "Notes", ...flags);
        assert.equal(code, 0);
        assert.equal(result.olderVersionsSkipped, 1);
        assert.equal(fs.readFileSync(target("notes/notes.txt"), "utf8"), "new");
        assert.equal(fs.readFileSync(target("notes/plan.md"), "utf8"), "# Plan");
    }
});

test("restore does not merge names that differ only in case", { skip: process.platform === "linux" }, async () => {
    const folder = vault.folder("Case");
    await vault.store(folder, "README.md", "upper");
    await vault.store(folder, "readme.md", "lower");
    const { code, result } = await vault.run("restore", target("case"), "--name", "Case");
    assert.equal(code, 1);
    assert.equal(result.restored.length, 1);
    assert.match(result.failed[0].error, /upper and lower case/);
});

test("restore never writes outside its folder, and still restores the rest", async () => {
    const folder = vault.folder("Hostile");
    for (const name of ["../escaped.txt", "a/../../escaped.txt", path.resolve(vault.root, "escaped.txt")]) await vault.store(folder, name, "x");
    await vault.store(folder, "fine.txt", "fine");
    const { code, result } = await vault.run("restore", target("hostile"), "--name", "Hostile");
    assert.equal(code, 1);
    assert.equal(result.failed.length, 3);
    assert.deepEqual(result.restored, ["fine.txt"]);
    assert.ok(!fs.existsSync(target("escaped.txt")));
});

test("restore refuses content that does not match its checksum", async () => {
    const folder = vault.folder("Corrupt");
    (await vault.store(folder, "a.txt", "right")).data = Buffer.from("wrong");
    const { code, result } = await vault.run("restore", target("corrupt"), "--name", "Corrupt");
    assert.equal(code, 1);
    assert.match(result.failed[0].error, /damaged/);
    assert.deepEqual(fs.readdirSync(target("corrupt")), []);
});

test("doctor says a file's state is unknown when the check itself fails", async () => {
    await vault.store(vault.folder("Check"), "a.txt", "a");
    for (const answer of [{ status: 500, body: { error: "connection lost" } }, { body: { error: "connection lost" } }]) {
        vault.check = () => answer;
        const { code, result } = await vault.run("doctor", "--deep");
        assert.equal(code, 1);
        assert.deepEqual(result.errors, [{ file: "Check/a.txt", error: "connection lost" }]);
        assert.deepEqual(result.problems, []);
    }
});
