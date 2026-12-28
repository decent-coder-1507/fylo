import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { describeBuild, makeCaption } from "../src/caption";
import { readInputs } from "../src/inputs";
import { messageUrl, run } from "../src/run";

const TOKEN = "123:test-token";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fylo-action-"));
let folder: string;
let received: Record<string, any>[] = [];
let answers: ((response: http.ServerResponse) => void)[] = [];

// Stands in for api.telegram.org
const server = http.createServer(async (request, response) => {
    const form = await new Response(request as any, { headers: request.headers as any }).formData();
    const document = form.get("document") as File;
    received.push({ url: request.url, ...Object.fromEntries(form), name: document.name, bytes: Buffer.from(await document.arrayBuffer()) });
    const answer = answers.shift();
    if (answer) return answer(response);
    response.end(JSON.stringify({ ok: true, result: { message_id: 100 + received.length } }));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = `http://127.0.0.1:${(server.address() as any).port}`;
const fail = (status: number, body: object) => (response: http.ServerResponse) => {
    response.statusCode = status;
    response.end(JSON.stringify({ ok: false, ...body }));
};

after(() => {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
    folder = fs.mkdtempSync(path.join(root, "t-"));
    received = [];
    answers = [];
});

const write = (name: string, content: string | Buffer = "apk") => {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), content);
};
const environment = (extra: Record<string, string> = {}) => ({
    "INPUT_BOT-TOKEN": TOKEN, "INPUT_CHAT-ID": "-1001234567890", INPUT_FILES: "out/**/*.apk",
    GITHUB_WORKSPACE: folder, GITHUB_REPOSITORY: "me/app", GITHUB_REF_NAME: "v1.2", GITHUB_SHA: "abcdef1234567", GITHUB_RUN_ID: "9",
    GITHUB_OUTPUT: path.join(folder, "output"), ...extra,
});

test("posts every matching file with its checksum and reports the messages", async () => {
    write("out/arm/a.apk", "first");
    write("out/x86/b [1].apk", "second");
    write("out/notes.txt");
    await run(environment({ INPUT_MESSAGE: "Nightly <b>", "INPUT_TOPIC-ID": "7" }), { server: address });

    assert.deepEqual(received.map(({ name }) => name), ["a.apk", "b [1].apk"]);
    assert.equal(received[0].url, `/bot${TOKEN}/sendDocument`);
    assert.equal(received[0].bytes.toString(), "first");
    assert.equal(received[0].message_thread_id, "7");
    assert.match(received[0].caption, /<b>app v1\.2<\/b>[\s\S]*Nightly &lt;b&gt;[\s\S]*me\/app\/commit\/abcdef1234567/);
    assert.equal(received[1].caption, `SHA-256: <code>${createHash("sha256").update("second").digest("hex")}</code>`);
    assert.equal(fs.readFileSync(path.join(folder, "output"), "utf8"), "message-ids=[101,102]\nmessage-url=https://t.me/c/1234567890/101\n");
});

test("a file matched twice is sent once, and names with brackets work", async () => {
    write("out/a[1].apk");
    await run(environment({ INPUT_FILES: "out/a[1].apk\nout/*.apk" }), { server: address });
    assert.equal(received.length, 1);
});

test("posts nothing when one of the files is missing, empty or too large", async () => {
    write("out/a.apk");
    await assert.rejects(run(environment({ INPUT_FILES: "out/a.apk\nout/none.aab" }), { server: address }), /No file matches "out\/none\.aab"/);
    write("out/empty.apk", "");
    await assert.rejects(run(environment(), { server: address }), /empty\.apk is empty/);
    fs.truncateSync(path.join(folder, "out/empty.apk"), 60_000_000);
    await assert.rejects(run(environment(), { server: address }), /60 MB.*api-id/);
    assert.equal(received.length, 0);
});

test("files over 50 MB take the other way, in the same order", async () => {
    write("out/a.apk");
    write("out/big.apk", "x");
    fs.truncateSync(path.join(folder, "out/big.apk"), 50_000_001);
    const large: string[] = [];
    let closed = 0;
    const connect = async () => ({ send: async ({ name }: { name: string }) => (large.push(name), 555), close: async () => { closed++; } });
    const ids = await run(environment({ "INPUT_API-ID": "1", "INPUT_API-HASH": "test-hash" }), { server: address, connect });
    assert.deepEqual(ids, [101, 555]);
    assert.deepEqual(large, ["big.apk"]);
    assert.equal(closed, 1);
});

test("waits when Telegram asks for it", async () => {
    write("out/a.apk");
    answers = [fail(429, { parameters: { retry_after: 1 }, description: "Too Many Requests" })];
    assert.deepEqual(await run(environment(), { server: address }), [102]);
});

test("explains refusals, and does not send again after a broken connection", async () => {
    write("out/a.apk");
    answers = [fail(400, { description: "Bad Request: chat not found" }), fail(401, { description: "Unauthorized" }), (response) => response.destroy()];
    await assert.rejects(run(environment(), { server: address }), /add the bot to the chat/);
    await assert.rejects(run(environment(), { server: address }), /token is wrong/);
    await assert.rejects(run(environment(), { server: address }), (error: Error) => /Check the chat/.test(error.message) && !error.message.includes(TOKEN));
    assert.equal(received.length, 3);
});

test("keeps the IDs of what was posted when a later file fails", async () => {
    write("out/a.apk");
    write("out/b.apk");
    answers = [(response) => response.end(JSON.stringify({ ok: true, result: { message_id: 5 } })), fail(403, { description: "Forbidden" })];
    await assert.rejects(run(environment(), { server: address }), /may not post/);
    assert.match(fs.readFileSync(path.join(folder, "output"), "utf8"), /message-ids=\[5\]/);
});

test("an unclear answer says that the file may have been posted", async () => {
    write("out/a.apk");
    answers = [fail(502, {}), (response) => response.end('{"ok":true,"resu')];
    await assert.rejects(run(environment(), { server: address }), /HTTP 502.*Check the chat/);
    await assert.rejects(run(environment(), { server: address }), /Check the chat/);
    assert.equal(received.length, 2);
});

test("saves the IDs before signing out, because that can fail", async () => {
    write("out/big.apk", "x");
    fs.truncateSync(path.join(folder, "out/big.apk"), 50_000_001);
    let saved = "";
    const connect = async () => ({ send: async () => 9, close: async () => { saved = fs.readFileSync(path.join(folder, "output"), "utf8"); } });
    await run(environment({ "INPUT_API-ID": "1", "INPUT_API-HASH": "test-hash" }), { server: address, connect });
    assert.match(saved, /message-ids=\[9\]/);
});

test("the built action fails when Telegram can't be reached for a large file", async () => {
    write("out/big.apk", "x");
    fs.truncateSync(path.join(folder, "out/big.apk"), 50_000_001);
    const offline = path.join(root, "offline.cjs");
    fs.writeFileSync(offline, `require("net").Socket.prototype.connect = function () { process.nextTick(() => this.destroy(new Error("offline"))); return this; };`);

    const { code, stdout } = await new Promise<{ code: any; stdout: string }>((resolve) => {
        execFile(process.execPath, ["--require", offline, path.join(import.meta.dirname, "../dist/index.cjs")], {
            env: { ...process.env, ...environment({ "INPUT_API-ID": "1", "INPUT_API-HASH": "test-hash" }) }, timeout: 90_000,
        }, (error, stdout) => resolve({ code: error?.code ?? 0, stdout }));
    });
    assert.equal(code, 1, stdout);
    assert.match(stdout, /::error::.*(Could not connect|did not answer).*Nothing was posted/);
});

test("rejects wrong settings", () => {
    assert.throws(() => readInputs(environment({ "INPUT_BOT-TOKEN": "" })), /from a fork/);
    assert.throws(() => readInputs(environment({ "INPUT_CHAT-ID": "my channel" })), /chat-id/);
    assert.throws(() => readInputs(environment({ "INPUT_API-ID": "5" })), /api-hash/);
    assert.throws(() => readInputs(environment({ "INPUT_TOPIC-ID": "x" })), /topic-id/);
});

test("captions stay within Telegram's limit and are never cut inside formatting", () => {
    const build = describeBuild(environment(), { head_commit: { message: "😀<&".repeat(900) + "\nsecond line" } }, "");
    const caption = makeCaption(build, "f".repeat(64));
    const visible = caption.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
    assert.ok(visible.length <= 1024 && visible.length > 1000, String(visible.length));
    assert.ok(visible.isWellFormed());
    assert.ok(!caption.includes("second line"));
});

test("pull requests show their number, title and real commit", () => {
    const build = describeBuild(environment(), { pull_request: { number: 12, title: "Fix login", head: { sha: "1111111222" } } }, "");
    assert.equal(build.title, "app #12");
    assert.equal(build.text, "Fix login");
    assert.equal(build.links[0].label, "1111111");
});

test("a run started by another workflow shows the commit that one built", () => {
    const event = { workflow_run: { head_sha: "2222222333", head_branch: "release", head_commit: { message: "Ship it\n\ndetails" } } };
    const build = describeBuild(environment(), event, "");
    assert.equal(build.title, "app release");
    assert.equal(build.text, "Ship it");
    assert.equal(build.links[0].label, "2222222");
});

test("links to messages", () => {
    assert.equal(messageUrl("@builds", 4), "https://t.me/builds/4");
    assert.equal(messageUrl("-55", 4), "");
});

test("the built action starts and hides the token in errors", () => {
    const main = path.join(import.meta.dirname, "../dist/index.cjs");
    const { status, stdout } = spawnSync(process.execPath, [main], { env: { ...process.env, ...environment({ INPUT_FILES: `none-${TOKEN}` }) }, encoding: "utf8" });
    assert.equal(status, 1);
    assert.equal(stdout.trim(), '::error::No file matches "none-***".');
});
