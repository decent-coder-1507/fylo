// What happens when the connection or the server fails for a moment.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { AddressInfo, createServer } from "node:net";
import { createVault } from "./vault.ts";

const vault = await createVault();
after(() => vault.close());
beforeEach(() => vault.reset());

/** An address where nothing is running. */
async function closedAddress() {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return `http://127.0.0.1:${port}/api`;
}
const count = (request: string) => vault.requests.filter((name) => name === request).length;

test("a sync survives lost connections, lost answers and a restarting proxy, and stores every file once", async () => {
    const troubles = ["connection lost", "answer lost", { status: 503 }] as const;
    vault.disturb = (request) => (request === "POST /uploads" ? troubles[count(request) - 1] : undefined);
    const { code, result } = await vault.run("sync", vault.local({ "a.txt": "a", "b.txt": "b" }), "--name", "Shaky");
    assert.equal(code, 0);
    assert.equal(result.uploaded.length, 2);
    assert.deepEqual(vault.names(), ["a.txt", "b.txt"]);
});

test("a delete whose answer was lost is not reported as a failure", async () => {
    const folder = vault.folder("Clean");
    await vault.store(folder, "old.txt", "old");
    vault.disturb = (request) => (request.startsWith("DELETE") && vault.files.some((file) => file.name === "old.txt") ? "answer lost" : undefined);
    const { code, result } = await vault.run("sync", vault.local({ "a.txt": "a" }), "--name", "Clean", "--delete", "--yes");
    assert.equal(code, 0);
    assert.equal(result.deleted.length, 1);
});

test("an interrupted large upload continues where it stopped", async () => {
    const content = Buffer.alloc(21 * 1024 * 1024, "x");
    const dir = vault.local({ "disk.img": content });
    vault.disturb = (request) => (request.endsWith("/chunks/2") ? { status: 500 } : undefined);
    assert.equal((await vault.run("sync", dir, "--name", "Resume")).code, 1);

    vault.disturb = () => undefined;
    vault.requests = [];
    assert.equal((await vault.run("sync", dir, "--name", "Resume")).code, 0);
    assert.equal(vault.requests.filter((request) => request.includes("/chunks/")).length, 1);
    assert.equal(vault.sessions.size, 1);
    assert.ok(vault.files[0].data.equals(content));
});

test("small files are sent three at a time, or as many as asked for", async () => {
    const dir = vault.local(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`${i}.txt`, `${i}`])));
    vault.uploadDelay = 100;
    await vault.run("sync", dir, "--name", "Default");
    assert.equal(vault.mostUploadsAtOnce, 3);
    vault.mostUploadsAtOnce = 0;
    await vault.run("sync", dir, "--name", "One", "--parallel", "1");
    assert.equal(vault.mostUploadsAtOnce, 1);
    assert.equal(vault.files.length, 16);
});

test("problems with the server are explained, also in JSON", async () => {
    const address = await closedAddress();
    const off = await vault.runPlain(["--json", "folders"], { env: { FYLO_API_URL: address } });
    assert.equal(off.code, 1);
    assert.ok(JSON.parse(off.stdout).error.includes(`${address}: nothing is running there`));

    const wrongToken = await vault.runPlain(["folders"], { env: { FYLO_TOKEN: "wrong" } });
    assert.equal(wrongToken.code, 1);
    assert.equal(wrongToken.stdout, "");
    assert.match(wrongToken.log, /refused the access token/);

    const wrongAddress = await vault.runPlain(["folders"], { env: { FYLO_API_URL: vault.url().replace("/api", "") } });
    assert.match(wrongAddress.log, /must end in \/api/);
});

test("the question before deleting does not end up in the JSON", async () => {
    await vault.store(vault.folder("Ask"), "old.txt", "old");
    const dir = vault.local({ "a.txt": "a" });
    const args = ["sync", dir, "--name", "Ask", "--delete"];

    const unanswered = await vault.runPlain(args, { env: { FYLO_JSON: "1" } });
    assert.deepEqual(JSON.parse(unanswered.stdout).obsolete.map((file: any) => file.file), ["old.txt"]);
    assert.match(unanswered.log, /Move 1 file.*to the trash/);

    const confirmed = await vault.runPlain(args, { env: { FYLO_JSON: "1" }, input: "y\n" });
    assert.equal(JSON.parse(confirmed.stdout).deleted.length, 1);
    assert.deepEqual(vault.names(), ["a.txt"]);
});

test("login checks the token before it saves it", async () => {
    const settings = path.join(vault.root, ".fylo", "config.json");
    const env = { FYLO_TOKEN: undefined };
    const saved = () => JSON.parse(fs.readFileSync(settings, "utf8"));

    assert.equal((await vault.runPlain(["login"], { env, input: "token\n" })).code, 0);
    assert.equal(saved().token, "token");
    assert.equal((await vault.runPlain(["login", "wrong"], { env })).code, 1);
    assert.equal(saved().token, "token");
    assert.equal((await vault.runPlain(["folders"], { env })).code, 0);
    if (process.platform !== "win32") assert.equal(fs.statSync(settings).mode & 0o777, 0o600);
});

test("settings from the environment are never saved, and the token is never shown by accident", async () => {
    const env = { FYLO_TOKEN: "from-the-environment", FYLO_API_URL: undefined };
    const settings = path.join(vault.root, ".fylo", "config.json");
    fs.rmSync(settings, { force: true });
    await vault.runPlain(["config", "set", "apiUrl", "http://example.test/api"], { env });
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, "utf8")), { apiUrl: "http://example.test/api", token: null });

    for (const args of [["config", "set", "token", "my-secret"], ["config", "show"], ["config", "show", "--json"]]) {
        const { stdout, log } = await vault.runPlain(args, { env: { FYLO_TOKEN: undefined } });
        assert.doesNotMatch(stdout + log, /my-secret/);
    }

    fs.writeFileSync(settings, "{ not json");
    const broken = await vault.runPlain(["folders"]);
    assert.equal(broken.code, 1);
    assert.match(broken.log, /config\.json can't be read/);
    fs.rmSync(settings);
});
