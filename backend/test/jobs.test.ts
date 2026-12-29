import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import sharp from "sharp";
import { pg, prisma } from "./postgres.ts";

// Loaded once the database is in place. A static import would not wait for it.
const { newFolder, upload } = await import("./helpers.ts");
const { aiConfig, AiRateLimitError, embeddingKey, findSimilarFiles, globalAiService, saveEmbedding } = await import("../src/modules/ai/index.ts");
const { applyAiSetting, nextAiJob, nextEmbedding, nextPreview } = await import("../src/modules/jobs/worker.ts");
const { JobLane } = await import("../src/modules/jobs/job-lane.ts");
const { deleteFileForever } = await import("../src/modules/files/files.service.ts");
const { searchFilesService } = await import("../src/modules/search/search.service.ts");
const { globalProcessorRegistry } = await import("../src/modules/previews/processors/registry.ts");
const { client } = await import("../src/lib/telegram/client.ts");

// Texts about the same subject point the same way, as with a real model
const subjects = ["invoice", "holiday", "engine"];
const vectorFor = (text: string) => Array.from({ length: 768 }, (_, i) => (i < 3 && text.toLowerCase().includes(subjects[i]) ? 5 : 0.01));
const ai = globalAiService as any;
const workingAi = () => {
    aiConfig.geminiApiKey = "test";
    ai.embed = async ({ text }: any) => ({ values: vectorFor(text) });
    ai.generateStructured = async () => ({ data: { summary: "A summary", tags: ["tag"] } });
};

const drain = async (step: () => Promise<string>) => {
    for (let i = 0; i < 50; i++) {
        const result = await step();
        if (result !== "worked") return result;
    }
    throw new Error("the worker never finished");
};
const drainAi = async () => {
    const result = await drain(nextAiJob);
    await drain(nextEmbedding);
    return result;
};
const recorded = () => new Promise((resolve) => setTimeout(resolve, 50)); // Uploads don't wait for the AI job to be recorded
const preview = (fileId: string) => prisma.filePreview.findUniqueOrThrow({ where: { fileId } });
const aiJob = (fileId: string) => prisma.fileAiProcessing.findUniqueOrThrow({ where: { fileId } });
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

beforeEach(async () => {
    await pg.exec('TRUNCATE "File", "Folder", "UploadSession" CASCADE');
    workingAi();
});
after(async () => {
    await prisma.$disconnect();
    await pg.close();
});

test("an uploaded image gets a preview", async () => {
    const image = await sharp({ create: { width: 40, height: 30, channels: 3, background: "red" } }).png().toBuffer();
    const file = await upload("red.png", image);
    assert.equal((await preview(file.id)).status, "PENDING");

    assert.equal(await drain(nextPreview), "idle");
    const done = await preview(file.id);
    assert.equal(done.status, "COMPLETED");
    assert.ok(done.thumbnailUrl);
});

test("a preview that fails is tried three times, with a pause in between", async (t) => {
    const file = await upload("broken.png", Buffer.from("not an image"));
    t.mock.method(console, "error", () => {});

    for (const attempt of [1, 2, 3]) {
        assert.equal(await drain(nextPreview), attempt < 3 ? "waiting" : "idle");
        assert.equal((await preview(file.id)).attempts, attempt);
        await prisma.filePreview.update({ where: { fileId: file.id }, data: { lastAttemptAt: minutesAgo(2) } });
    }
    assert.equal((await preview(file.id)).status, "FAILED");
});

test("a file that crashes the server while making its preview is given up on", async (t) => {
    const file = await upload("bomb.png", Buffer.from("x"));
    t.mock.method(console, "error", () => {});
    const processor = globalProcessorRegistry.getProcessor("image/png", "bomb.png")!;
    // A crash leaves the record as it was when the work started
    const seen: any[] = [];
    t.mock.method(processor, "process", async () => { seen.push(await preview(file.id)); throw new Error("crash"); });

    await drain(nextPreview);
    assert.deepEqual([seen[0].status, seen[0].attempts], ["PROCESSING", 1]);

    await prisma.filePreview.update({ where: { fileId: file.id }, data: { status: "PROCESSING", attempts: 3, startedAt: minutesAgo(5) } });
    assert.equal(await drain(nextPreview), "waiting", "it may still be running");
    await prisma.filePreview.update({ where: { fileId: file.id }, data: { startedAt: minutesAgo(16) } });
    assert.equal(await drain(nextPreview), "idle");
    assert.equal((await preview(file.id)).status, "FAILED");
    assert.equal(seen.length, 1);
});

test("nothing is attempted while Telegram is not signed in", async () => {
    const file = await upload("a.png", Buffer.from("x"));
    await recorded();
    client.isUserAuthorized = async () => false;
    try {
        assert.equal(await nextPreview(), "waiting");
        assert.equal(await nextAiJob(), "waiting");
    } finally {
        client.isUserAuthorized = async () => true;
    }
    assert.equal((await preview(file.id)).attempts, 0);
    assert.equal((await aiJob(file.id)).attempts, 0);
});

test("text files are summarised, and found by meaning", async () => {
    const folder = await newFolder("Papers");
    const bill = await upload("a.txt", Buffer.from("Invoice for the kitchen"), folder.id);
    const trip = await upload("b.txt", Buffer.from("Holiday in Rome"));
    const motor = await upload("c.txt", Buffer.from("Engine manual"));
    await recorded();
    assert.equal(await drainAi(), "idle");
    assert.deepEqual([(await aiJob(bill.id)).status, (await aiJob(bill.id)).summary], ["COMPLETED", "A summary"]);

    const search = async (query: string, folderId?: string) => (await searchFilesService({ query, folderId, minScore: 0.5 })).files.map((f) => f.id);
    assert.deepEqual(await search("unpaid invoice"), [bill.id]);
    assert.deepEqual(await search("holiday plans"), [trip.id]);
    assert.deepEqual(await search("holiday plans", folder.id), []);

    const all = await findSimilarFiles(vectorFor("engine"));
    assert.equal(all[0].fileId, motor.id);
    assert.ok(Math.abs(all[0].score - 1) < 0.001, `the same direction scores 1, not ${all[0].score}`);
    assert.equal(all.length, 3);
    assert.deepEqual((await findSimilarFiles(vectorFor("engine"), { fileId: trip.id })).map((m) => m.fileId), [trip.id]);

    await deleteFileForever(motor.id, {});
    assert.equal(await prisma.fileEmbedding.count({ where: { fileId: motor.id } }), 0);
});

test("files are embedded again after the model changes, and old vectors are not searched", async () => {
    const file = await upload("a.txt", Buffer.from("Invoice"));
    await recorded();
    await drainAi();
    await prisma.fileEmbedding.update({ where: { fileId: file.id }, data: { model: "older-model/768" } });
    assert.deepEqual(await findSimilarFiles(vectorFor("invoice")), []);

    await drainAi();
    assert.equal((await prisma.fileEmbedding.findUniqueOrThrow({ where: { fileId: file.id } })).model, embeddingKey);
});

test("without an AI key files are skipped and search uses names, and adding a key catches up", async () => {
    aiConfig.geminiApiKey = "";
    const file = await upload("invoice.txt", Buffer.from("Invoice"));
    await recorded();
    assert.equal(await nextAiJob(), "idle");
    assert.equal((await aiJob(file.id)).status, "SKIPPED");
    const found = await searchFilesService({ query: "invoice", mode: "semantic" });
    assert.deepEqual([found.mode, found.files.length], ["keyword", 1]);

    aiConfig.geminiApiKey = "test";
    await applyAiSetting();
    assert.equal(await drainAi(), "idle");
    assert.equal((await aiJob(file.id)).status, "COMPLETED");
    assert.equal(await prisma.fileEmbedding.count(), 1);
});

test("a rate limit does not use up a file's attempts", async (t) => {
    const file = await upload("a.txt", Buffer.from("Invoice"));
    await recorded();
    t.mock.method(ai, "generateStructured", async () => { throw new AiRateLimitError("slow down"); });
    for (let i = 0; i < 4; i++) {
        await assert.rejects(nextAiJob(), /slow down/);
        await prisma.fileAiProcessing.update({ where: { fileId: file.id }, data: { startedAt: minutesAgo(2) } });
    }
    const job = await aiJob(file.id);
    assert.deepEqual([job.status, job.attempts], ["PENDING", 0]);
});

test("a file the AI can't handle fails after three attempts, and so do jobs left over from older versions", async (t) => {
    const file = await upload("a.txt", Buffer.from("Invoice"));
    const leftOver = await upload("b.txt", Buffer.from("Holiday"));
    await recorded();
    await prisma.fileAiProcessing.update({ where: { fileId: leftOver.id }, data: { attempts: 3 } });
    t.mock.method(console, "error", () => {});
    t.mock.method(ai, "generateStructured", async () => { throw new Error("bad answer"); });

    for (const status of ["PENDING", "PENDING", "FAILED"]) {
        await drainAi();
        assert.equal((await aiJob(file.id)).status, status);
        await prisma.fileAiProcessing.update({ where: { fileId: file.id }, data: { startedAt: minutesAgo(2) } });
    }
    assert.equal((await aiJob(leftOver.id)).status, "FAILED");
});

test("only the start of a large text file is read, and other large files are left alone", async () => {
    const line = "Invoice line\n";
    const big = await upload("big.csv", Buffer.from(line.repeat(Math.ceil((12 * 1024 * 1024) / line.length))));
    const pdf = await upload("huge.pdf", Buffer.from("%PDF-"));
    await prisma.file.update({ where: { id: pdf.id }, data: { size: 60 * 1024 * 1024 } });
    await recorded();
    const reads = tMessages();
    await drainAi();
    reads.stop();
    assert.equal((await aiJob(big.id)).status, "COMPLETED");
    assert.equal((await aiJob(pdf.id)).status, "SKIPPED");
    assert.equal(reads.count, 1);
});

/** Counts downloads from Telegram. */
function tMessages() {
    const original = client.downloadMedia;
    const counter = { count: 0, stop: () => { client.downloadMedia = original; } };
    client.downloadMedia = (async (message: any) => { counter.count++; return (original as any)(message); }) as any;
    return counter;
}

test("a lane does not miss work added while it is busy, and recovers from errors", async (t) => {
    t.mock.method(console, "error", () => {});
    const lane = new JobLane("Test", 5);
    const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    let jobs = 1;
    let done = 0;
    lane.start(async () => {
        if (jobs === 0) {
            await settle(10); // Looking for work, while more is added
            return "idle";
        }
        jobs--;
        done++;
        return "worked";
    });
    await settle(5);
    jobs++;
    lane.wake();
    await settle(50);
    assert.equal(done, 2);
    lane.stop();

    let calls = 0;
    lane.start(async () => { if (++calls < 3) throw new Error("database is asleep"); return "idle"; });
    await settle(150);
    assert.equal(calls, 3);
    lane.stop();
    lane.wake();
    await settle(20);
    assert.equal(calls, 3, "a stopped lane stays stopped");
});

test("saving a vector twice replaces it", async () => {
    const file = await upload("a.bin", Buffer.from("x"));
    await saveEmbedding(file.id, vectorFor("invoice"));
    await saveEmbedding(file.id, vectorFor("holiday"));
    assert.ok((await findSimilarFiles(vectorFor("holiday")))[0].score > 0.99);
});
