import "./fakes";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { install } from "./fakes";

const { client } = await install();
const { downloadContent } = await import("../src/lib/telegram/download");
const message = (buf: Buffer) => ({ media: { document: { id: buf, size: BigInt(buf.length) } }, buf });

test("puts pieces that arrive out of order back together", async () => {
    for (const size of [1, 512 * 1024, 512 * 1024 + 1, 10 * 1024 * 1024, 3_333_333]) {
        const content = randomBytes(size);
        assert.ok(content.equals(await downloadContent(message(content)) as Buffer), `${size} bytes`);
    }
});

test("asks for a few pieces at once, not for all of them", async (t) => {
    const original = client.iterDownload;
    t.after(() => { client.iterDownload = original; });
    let open = 0, most = 0;
    client.iterDownload = async function* (options: any) {
        most = Math.max(most, ++open);
        await new Promise((resolve) => setTimeout(resolve, 2));
        yield* original(options);
        open--;
    };
    await downloadContent(message(randomBytes(10 * 1024 * 1024)));
    assert.equal(most, 4);
});

test("fails when a piece is short or does not arrive, and stops asking", async (t) => {
    const original = client.iterDownload;
    t.after(() => { client.iterDownload = original; });
    const content = randomBytes(10 * 1024 * 1024);
    for (const [broken, reason] of [
        [async function* () { yield Buffer.alloc(100); }, /100 bytes instead of 524288/],
        [async function* () { throw new Error("connection lost"); }, /connection lost/],
    ] as const) {
        let calls = 0;
        client.iterDownload = (options: any) => (calls++, Number(options.offset) === 1024 * 1024 ? broken() : original(options));
        await assert.rejects(downloadContent(message(content)), reason);
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.ok(calls < 20, `${calls} requests`);
    }
});

test("progress that arrives after a failure does not start the stall timer again", async () => {
    const { withStallLimit } = await import("../src/lib/telegram/requests");
    let report!: any;
    await assert.rejects(withStallLimit(async (onProgress) => { report = onProgress; throw new Error("failed"); }, 10), /failed/);
    report();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(report.isCanceled, false);
});
