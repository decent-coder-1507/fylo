import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { createVault } from "./vault.ts";

const vault = await createVault();
after(() => vault.close());
beforeEach(() => vault.reset());

function repository(files: Record<string, string>) {
    const dir = vault.local(files);
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    git("init", "--initial-branch", "feature");
    git("add", ".");
    git("commit", "--message", "first");
    return { dir, git, commit: git("rev-parse", "HEAD") };
}

test("sync leaves out secrets, dependencies and what .fyloignore and --exclude name", async () => {
    const dir = vault.local({
        ".env": "SECRET", "api/.env.local": "SECRET", ".git/config": "git", "web/node_modules/x/index.js": "x", "a.fylo-partial": "half",
        ".fyloignore": "*.log\n!.env.example\n", ".env.example": "example", "debug.log": "log", "cache/x.bin": "x", "app.js": "app",
    });
    const { code, result } = await vault.run("sync", dir, "--name", "Rules", "--exclude", "cache/", "--exclude", "*.tmp");
    assert.equal(code, 0);
    assert.deepEqual(vault.names(), [".env.example", ".fyloignore", "app.js"]);
    assert.deepEqual(result.excluded.sort(), [".env", ".git/", "a.fylo-partial", "api/.env.local", "cache/", "debug.log", "web/node_modules/"]);
});

test("sync never follows links, and carries on after a path it can't read", async () => {
    const dir = vault.local({ "a.txt": "a", "sub/b.txt": "b" });
    fs.symlinkSync(dir, path.join(dir, "loop"), "junction");
    fs.symlinkSync(path.join(dir, "missing"), path.join(dir, "dangling"), "junction");
    const linked = await vault.run("sync", dir, "--name", "Links");
    assert.equal(linked.code, 0);
    assert.deepEqual(linked.result.links, ["dangling", "loop"]);
    assert.deepEqual(vault.names(), ["a.txt", "sub/b.txt"]);
});

test("sync reports files and folders without read permission", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
    await vault.store(vault.folder("Locked"), "locked/inside.txt", "stored earlier");
    const dir = vault.local({ "a.txt": "a", "secret.txt": "s", "locked/inside.txt": "i" });
    fs.chmodSync(path.join(dir, "secret.txt"), 0);
    fs.chmodSync(path.join(dir, "locked"), 0);
    const { code, result } = await vault.run("sync", dir, "--name", "Locked", "--delete", "--yes");
    fs.chmodSync(path.join(dir, "locked"), 0o700);
    assert.equal(code, 1);
    assert.deepEqual(result.failed.map((failure: any) => failure.file).sort(), ["locked", "secret.txt"]);
    assert.deepEqual(vault.names(), ["a.txt", "locked/inside.txt"]);
});

test("a dry run changes nothing", async () => {
    const folder = vault.folder("Dry");
    await vault.store(folder, "old.txt", "old");
    const { result } = await vault.run("sync", vault.local({ "new.txt": "new" }), "--name", "Dry", "--delete", "--dry-run");
    assert.deepEqual([result.uploaded[0].file, result.deleted[0].file], ["new.txt", "old.txt"]);
    assert.deepEqual(vault.names(), ["old.txt"]);
    assert.equal((await vault.run("sync", vault.local({ "x.txt": "x" }), "--name", "Not there", "--dry-run")).code, 0);
    assert.equal(vault.folders.length, 1);
});

test("the commit and branch come from the repository of the files, not from the current folder", async () => {
    const [files, elsewhere] = [repository({ "dist/app.js": "app" }), repository({ "other.js": "other" })];
    await vault.runPlain(["sync", path.join(files.dir, "dist"), "--name", "App"], { cwd: elsewhere.dir });
    assert.equal(vault.files[0].commitHash, files.commit);
    assert.equal(vault.files[0].branchName, "feature");

    files.git("checkout", "--detach");
    fs.writeFileSync(path.join(files.dir, "dist/app.js"), "changed");
    await vault.runPlain(["sync", path.join(files.dir, "dist"), "--name", "App"], { env: { GITHUB_HEAD_REF: "", GITHUB_REF_NAME: "v1.2.0" } });
    assert.equal(vault.files[0].branchName, "v1.2.0");
});

test("a git program in the current folder is never run", { skip: process.platform !== "win32" }, async () => {
    const dir = vault.local({ "a.txt": "a" });
    // Prints a complaint and succeeds, whatever it is asked. If it ran, the complaint would be recorded as the commit
    fs.copyFileSync(path.join(process.env.SystemRoot!, "System32", "attrib.exe"), path.join(dir, "git.exe"));
    const env = { NoDefaultCurrentDirectoryInExePath: undefined, PATH: path.dirname(process.execPath), Path: undefined };
    await vault.runPlain(["upload", "a.txt"], { cwd: dir, env });
    assert.equal(vault.files.length, 1);
    assert.equal(vault.files[0].commitHash, undefined);
});

test("upload stores a file in a folder by name, and points to sync for a whole folder", async () => {
    const dir = vault.local({ "app.zip": "zip" });
    const { code, result } = await vault.run("upload", path.join(dir, "app.zip"), "--name", "Builds", "--project", "app", "--version", "2.0", "--no-session");
    assert.equal(code, 0);
    assert.deepEqual([result.name, result.projectName, result.projectVersion], ["app.zip", "app", "2.0"]);
    assert.equal(vault.folders.find((folder) => folder.id === result.folderId)?.name, "Builds");
    assert.match((await vault.run("upload", dir)).result.error, /use: fylo sync/);
});

test("ls, search and rm find and delete files by ID", async () => {
    const [builds, notes] = [vault.folder("Builds"), vault.folder("Notes")];
    const app = await vault.store(builds, "app.zip", "app", { projectName: "app" });
    await vault.store(notes, "todo.txt", "todo");

    assert.deepEqual((await vault.run("ls")).result.map((file: any) => file.name), ["app.zip", "todo.txt"]);
    assert.deepEqual((await vault.run("ls", "builds")).result.map((file: any) => file.id), [app.id]);
    assert.deepEqual((await vault.run("ls", "--project", "app")).result.map((file: any) => file.id), [app.id]);
    assert.match((await vault.run("ls", "missing")).result.error, /no folder "missing"/);
    assert.deepEqual((await vault.run("search", "todo", "--name", "Notes")).result.files.map((file: any) => file.name), ["todo.txt"]);

    assert.equal((await vault.run("rm", app.id, "wrong-id", "--yes")).code, 1);
    assert.equal((await vault.run("rm", app.id)).code, 1);
    assert.equal(vault.files.length, 2);
    assert.equal((await vault.run("rm", app.id, "--yes")).result.deleted[0].file, "Builds/app.zip");
    assert.deepEqual(vault.names(), ["todo.txt"]);
});

test("what rm deletes can be restored from the trash, unless it is deleted for good", async () => {
    const files = await Promise.all(["a.txt", "b.txt", "secret.txt"].map((name) => vault.store(null, name, name)));
    const [a, b, secret] = files.map((file) => file.id);
    assert.match((await vault.runPlain(["rm", a, b, "--yes"])).stdout, /Moved a\.txt to the trash/);
    await vault.run("rm", secret, "--permanent", "--yes");
    assert.deepEqual((await vault.run("trash")).result.files.map((file: any) => file.path), ["a.txt", "b.txt"]);

    assert.match((await vault.run("trash", "restore", a, secret)).result.error, new RegExp(`Nothing was restored.*${secret}`));
    assert.deepEqual(vault.names(), []);
    assert.equal((await vault.run("trash", "restore", a)).code, 0);
    assert.deepEqual(vault.names(), ["a.txt"]);

    // Someone else empties the trash after the list was read
    vault.beforeRestore = () => { vault.trash = []; };
    const late = await vault.runPlain(["trash", "restore", b]);
    assert.deepEqual([late.code, /no longer in the trash/.test(late.stdout)], [1, true]);
    vault.trash = [{ ...vault.files[0], id: b }];

    assert.equal((await vault.run("trash", "empty")).code, 1, "it asks first");
    assert.equal(vault.trash.length, 1);
    assert.deepEqual((await vault.run("trash", "empty", "--yes")).result, { deleted: 1, failed: 0 });
    assert.match((await vault.runPlain(["trash"])).stdout, /The trash is empty/);
});

test("the index is restored from the newest copy in Telegram, or from a chosen one", async () => {
    assert.match((await vault.run("index", "restore")).result.error, /no backups/);
    vault.backups = [
        // Made by the new, almost empty database, before anyone restored the lost one
        { id: 9, createdAt: "2026-12-30T10:00:00Z", files: 1, size: 100, encrypted: false, fromThisDatabase: true },
        { id: 7, createdAt: "2026-12-29T10:00:00Z", files: 70, size: 900, encrypted: true, fromThisDatabase: false, password: "open sesame" },
        { id: 5, createdAt: "2026-12-28T10:00:00Z", files: 50, size: 800, encrypted: false, fromThisDatabase: false },
    ];
    assert.deepEqual((await vault.run("index", "backups")).result.map((backup: any) => backup.id), [9, 7, 5]);
    assert.equal((await vault.run("index", "restore", "--id", "5")).result.added.files, 50);
    assert.match((await vault.runPlain(["index", "restore", "--id", "5"])).stdout, /2 of the added file\(s\) are no longer in Telegram/);
    assert.match((await vault.run("index", "restore", "--id", "6")).result.error, /no backup 6/);
    const restore = (password: string) => vault.runPlain(["--json", "index", "restore"], { input: `${password}\n` });
    assert.equal(JSON.parse((await restore("open sesame")).stdout).added.files, 70);
    assert.equal((await restore("wrong")).code, 1);
    assert.equal((await vault.run("index", "backup")).result.encrypted, false);
});

test("share creates, lists and turns off links", async () => {
    const file = await vault.store(vault.folder("Public"), "a.txt", "a");
    const { result: link } = await vault.run("share", "create", file.id, "--hours", "24", "--max-uses", "2");
    assert.deepEqual([link.expiresInHours, link.maxUses], [24, 2]);
    assert.match((await vault.runPlain(["share", "list"])).stdout, /a\.txt .*0 of 2/);
    assert.equal((await vault.run("share", "create", file.id, "--hours", "0")).code, 1);
    assert.equal((await vault.run("share", "off", link.id)).code, 0);
    assert.deepEqual((await vault.run("share", "list", "--file", file.id)).result, []);
});

test("download saves into an existing folder", async () => {
    const file = await vault.store(vault.folder("Files"), "sub/a.txt", "content");
    const dir = vault.local({});
    assert.equal((await vault.run("download", file.id, "--output", dir)).code, 0);
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "content");
    assert.match((await vault.run("download", file.id, "--output", dir)).result.error, /already exists/);
});

test("two folders with one name keep their directories, whichever has the newest file", async () => {
    const [first, second] = [vault.folder("Same", "1"), vault.folder("same", "2")];
    await vault.store(first, "a.txt", "first", { createdAt: "2026-01-01T00:00:00Z" });
    await vault.store(second, "b.txt", "second", { createdAt: "2026-02-01T00:00:00Z" });
    const before = await vault.run("restore", vault.local({}), "--all", "--dry-run");
    vault.files[0].createdAt = "2026-03-01T00:00:00Z";
    const later = await vault.run("restore", vault.local({}), "--all", "--dry-run");
    assert.deepEqual(before.result.restored.sort(), later.result.restored.sort());
});

test("fylo --version shows the version of the command line", async () => {
    const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    for (const option of ["--version", "-v", "--version-cli"]) {
        assert.deepEqual(await vault.runPlain([option]), { code: 0, stdout: `${version}\n`, log: "" });
    }
    assert.equal((await vault.runPlain(["sync"])).code, 1);
});
