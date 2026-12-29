// Summaries and search vectors when something goes wrong: bad answers, rate limits, outages, copies, unreadable files.
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import sharp from "sharp";
import { pg, prisma } from "./postgres.ts";

const { upload } = await import("./helpers.ts");
const {
    aiConfig, AiAuthError, AiInvalidRequestError, AiModelError, AiProviderError, AiRateLimitError, AiResponseError, AiTimeoutError,
    getGeminiClient, globalAiService, mapToAiError,
} = await import("../src/modules/ai/index.ts");
const { applyAiSetting, nextAiJob, nextEmbedding } = await import("../src/modules/jobs/worker.ts");
const { JobLane } = await import("../src/modules/jobs/job-lane.ts");
const { embedFile, retryAiProcessing } = await import("../src/modules/ai-processing/ai-processing.service.ts");
const { exportIndex, importIndex } = await import("../src/modules/vault-index/vault-index.service.ts");
const { client } = await import("../src/lib/telegram/client.ts");

aiConfig.geminiApiKey = "test";
// Stands in for Google, so that everything on this side of it is the real code
const gemini = getGeminiClient().models as any;
let prompts: string[] = [];
let embedded: string[] = [];
const answer = (data: object) => ({ text: JSON.stringify(data), candidates: [{ finishReason: "STOP" }] });
const summary = { summary: "A summary", tags: ["tag"] };
const httpError = (status: number, error: object = { message: "Refused" }) => Object.assign(new Error(JSON.stringify({ error })), { status });

const drain = async (step: () => Promise<string>) => {
    for (let i = 0; i < 50; i++) {
        const result = await step();
        if (result !== "worked") return result;
    }
    throw new Error("the worker never finished");
};
const add = async (name: string, content: string | Buffer) => {
    const file = await upload(name, Buffer.from(content));
    await new Promise((resolve) => setTimeout(resolve, 50)); // Uploads don't wait for the AI job to be recorded
    return file;
};
const aiJob = (fileId: string) => prisma.fileAiProcessing.findUniqueOrThrow({ where: { fileId } });
const minuteLater = () => prisma.fileAiProcessing.updateMany({
    where: { startedAt: { not: null } }, data: { startedAt: new Date(Date.now() - 2 * 60_000) },
});
/** Counts downloads from Telegram while something runs. */
const countDownloads = async (work: () => Promise<unknown>) => {
    const original = client.downloadMedia as any;
    let count = 0;
    client.downloadMedia = (async (message: any) => { count++; return original(message); }) as any;
    try {
        await work();
    } finally {
        client.downloadMedia = original;
    }
    return count;
};

beforeEach(async (t: any) => {
    await pg.exec('TRUNCATE "File", "Folder", "UploadSession" CASCADE');
    t.mock.method(console, "error", () => {});
    prompts = [];
    embedded = [];
    gemini.generateContent = async ({ contents }: any) => { prompts.push(contents); return answer(summary); };
    gemini.embedContent = async ({ contents }: any) => { embedded.push(contents); return { embeddings: [{ values: Array(768).fill(1) }] }; };
});
after(async () => {
    await prisma.$disconnect();
    await pg.close();
});

test("errors are told apart by their HTTP status, not by the words in them", () => {
    const wrongKey = { message: "API key not valid", details: [{ reason: "API_KEY_INVALID" }] };
    const cases: [error: any, type: any][] = [
        [httpError(429), AiRateLimitError],
        [httpError(403), AiAuthError],
        [httpError(400, wrongKey), AiAuthError],
        [httpError(400, { message: "The author exceeded the rate limit of the API key" }), AiInvalidRequestError],
        [httpError(404), AiModelError],
        [httpError(503), AiProviderError],
        [new TypeError("fetch failed: unauthorized"), AiProviderError],
        [new DOMException("", "TimeoutError"), AiTimeoutError],
    ];
    for (const [error, type] of cases) assert.equal(mapToAiError(error).constructor, type, error.message);
    assert.match(mapToAiError(httpError(404, { message: "models/x is retired" })).message, /not available: models\/x is retired$/);
});

test("an unusable answer is an error that doesn't repeat what it said", async () => {
    const ask = () => globalAiService.generateStructured("flash", { prompt: "x", responseSchema: {} });
    let calls = 0;
    const answers: [answer: object, message: string][] = [
        [{ text: '{"summary":"How the author signs', candidates: [{ finishReason: "MAX_TOKENS" }] }, "Gemini's answer was incomplete (MAX_TOKENS)"],
        [{ text: undefined, promptFeedback: { blockReason: "SAFETY" } }, "Gemini gave no answer (SAFETY)"],
    ];
    for (const [response, message] of answers) {
        calls = 0;
        gemini.generateContent = async () => { calls++; return response; };
        await assert.rejects(ask(), (error: any) => error instanceof AiResponseError && error.message === message);
        assert.equal(calls, 1, "asking the same again right away costs money and changes nothing");
    }
});

test("a request that takes too long is ended before the next one", async () => {
    let running = 0;
    let calls = 0;
    gemini.generateContent = ({ config }: any) => new Promise((_, reject) => {
        assert.equal(running, 0);
        calls++;
        running++;
        config.abortSignal.addEventListener("abort", () => { running--; reject(new Error("aborted")); });
    });
    await assert.rejects(globalAiService.generateStructured("flash", { prompt: "x", responseSchema: {}, timeoutMs: 20 }), AiTimeoutError);
    assert.deepEqual([calls, running], [3, 0]);
});

test("a file with bad answers doesn't hold up the others, and fails after three attempts", async () => {
    const bad = await add("auth.md", "How the author signs in, and the rate limit");
    const good = await add("later.md", "Something else");
    gemini.generateContent = async ({ contents }: any) =>
        contents.includes("auth.md") ? { text: '{"summary":"How the author signs in, and the rate limit' } : answer(summary);

    await drain(nextAiJob);
    assert.equal((await aiJob(good.id)).status, "COMPLETED");
    for (let i = 0; i < 2; i++) {
        await minuteLater();
        await drain(nextAiJob);
    }
    const job = await aiJob(bad.id);
    assert.deepEqual([job.status, job.attempts], ["FAILED", 3]);
});

test("the text of a file that is deleted while it is read is sent to nobody, until the file is restored", async () => {
    const file = await add("private.md", "Private text");
    const setDeletedAt = (deletedAt: Date | null) => prisma.file.update({ where: { id: file.id }, data: { deletedAt } });
    const original = client.downloadMedia as any;
    client.downloadMedia = (async (message: any) => { await setDeletedAt(new Date()); return original(message); }) as any;
    try {
        await drain(nextAiJob);
    } finally {
        client.downloadMedia = original;
    }
    await embedFile(file.id);
    assert.deepEqual([prompts, embedded], [[], []]);
    assert.deepEqual([(await aiJob(file.id)).status, (await aiJob(file.id)).attempts], ["PENDING", 0]);

    await setDeletedAt(null);
    await drain(nextAiJob);
    assert.equal((await aiJob(file.id)).status, "COMPLETED");
    assert.match(prompts[0], /Private text/);
});

test("an answer without a summary is not a result", async () => {
    gemini.generateContent = async () => answer({});
    const file = await add("a.md", "Text");
    await drain(nextAiJob);
    const job = await aiJob(file.id);
    assert.deepEqual([job.status, job.error], ["PENDING", "The answer has no summary"]);
});

test("while summaries are rate limited, files are still found by meaning, and are downloaded once", async (t) => {
    t.mock.method(globalAiService as any, "generateStructured", async () => { throw new AiRateLimitError("slow down"); });
    const first = await add("one.md", "First");
    const second = await add("two.md", "Second");

    const downloads = await countDownloads(async () => {
        for (let i = 0; i < 6; i++) {
            await assert.rejects(drain(nextAiJob), /slow down/);
            await minuteLater();
        }
    });
    assert.equal(downloads, 2);
    assert.equal(await drain(nextEmbedding), "idle");
    assert.deepEqual(embedded.sort(), ["one.md\n\nFirst", "two.md\n\nSecond"]);
    for (const { id } of [first, second]) assert.deepEqual([(await aiJob(id)).status, (await aiJob(id)).attempts], ["PENDING", 0]);
});

test("new files during a rate limit don't make it last longer", async (t) => {
    const waits: number[] = [];
    t.mock.method(console, "error", (message: string) => { waits.push(Number(message.match(/in (\d+)s/)?.[1])); });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    const lane = new JobLane("Test", 60_000);
    lane.start(async () => { throw new AiRateLimitError("slow down"); });
    await settle();
    for (let i = 0; i < 6; i++) {
        lane.jobAdded();
        await settle();
    }
    assert.deepEqual(waits, [60]);

    lane.wake();
    await settle();
    assert.deepEqual(waits, [60, 60], "someone who asks for it gets a new attempt, from the start");
    lane.stop();
});

test("a job added while a lane recovers from an error is not missed", async () => {
    const lane = new JobLane("Test", 5);
    let failed = false;
    let jobs = 0;
    let done = 0;
    lane.start(async () => {
        if (!failed) {
            failed = true;
            throw new Error("database is asleep");
        }
        if (jobs === 0) {
            await new Promise((resolve) => setTimeout(resolve, 20)); // Looking for work, while more is added
            return "idle";
        }
        jobs--;
        done++;
        return "worked";
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    jobs++;
    lane.jobAdded();
    await new Promise((resolve) => setTimeout(resolve, 60));
    lane.stop();
    assert.equal(done, 1);
});

test("nothing is made up about files without text, and they are found by name and details", async () => {
    const image = await sharp({ create: { width: 10, height: 10, channels: 3, background: "red" } }).png().toBuffer();
    const files = [await add("revenue-chart.png", image), await add("empty.txt", ""), await add("app-release.apk", "PK")];
    await prisma.file.update({ where: { id: files[2].id }, data: { projectName: "payments", projectVersion: "2.4.1", tags: ["android"] } });
    await drain(nextAiJob);
    await drain(nextEmbedding);

    assert.deepEqual(prompts, []);
    for (const { id } of files) assert.deepEqual([(await aiJob(id)).status, (await aiJob(id)).summary], ["SKIPPED", null]);
    assert.deepEqual(embedded.sort(), ["app-release.apk\n\npayments 2.4.1 android", "empty.txt", "revenue-chart.png"]);
});

test("UTF-16 text is read, zero bytes are left out, and content that is not text is skipped", async () => {
    const written = await add("build.txt", Buffer.from("\ufeffBuild failed: missing module\r\n", "utf16le"));
    const log = await add("server.txt", `${"Listening on port 5000\n".repeat(10)}\0`);
    const binary = await add("data.txt", Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7) % 256)));
    await drain(nextAiJob);
    assert.deepEqual([(await aiJob(written.id)).status, (await aiJob(written.id)).extractedText], ["COMPLETED", "Build failed: missing module"]);
    assert.equal((await aiJob(log.id)).status, "COMPLETED");
    assert.deepEqual([(await aiJob(binary.id)).status, (await aiJob(binary.id)).extractionMetadata], ["SKIPPED", { reason: "The content is not text" }]);
});

test("indentation is kept", async () => {
    const yaml = "services:\n  web:\n    ports: 80\n  db:\n    ports: 5432";
    const file = await add("deploy.yaml", `${yaml.replaceAll("\n", "  \r\n")}\n\n`);
    await drain(nextAiJob);
    assert.equal((await aiJob(file.id)).extractedText, yaml);
});

test("copies of a file reuse its results", async () => {
    const files = [];
    for (let i = 0; i < 4; i++) files.push(await add(`v${i}-config.json`, '{"same":true}'));
    const other = await add("other.json", '{"same":false}');
    const downloads = await countDownloads(() => drain(nextAiJob));
    await drain(nextEmbedding);

    assert.deepEqual([prompts.length, embedded.length, downloads], [2, 2, 2]);
    for (const { id } of [...files, other]) {
        const job = await aiJob(id);
        assert.deepEqual([job.status, job.summary, job.suggestedTags, job.result], ["COMPLETED", "A summary", ["tag"], summary]);
    }
    assert.equal(await prisma.fileEmbedding.count(), 5);
});

test("files restored from an index are analysed when the server starts", async () => {
    await add("notes.md", "Hello");
    const index = JSON.parse(JSON.stringify(await exportIndex(), (_, value) => (typeof value === "bigint" ? String(value) : value)));
    await pg.exec('TRUNCATE "File", "Folder", "UploadSession" CASCADE');
    await importIndex(index);
    assert.equal(await prisma.file.count(), 1);

    await applyAiSetting();
    await drain(nextAiJob);
    await drain(nextEmbedding);
    assert.equal(await prisma.fileAiProcessing.count({ where: { status: "COMPLETED" } }), 1);
    assert.equal(await prisma.fileEmbedding.count(), 1);
});

test("an outage makes the worker wait, and what failed can be tried again", async (t) => {
    const mock = t.mock.method(globalAiService as any, "generateStructured", async () => { throw new AiProviderError("overloaded"); });
    const file = await add("a.md", "Text");
    for (let i = 0; i < 3; i++) {
        await assert.rejects(drain(nextAiJob), /overloaded/);
        await minuteLater();
    }
    assert.equal((await aiJob(file.id)).status, "FAILED");
    mock.mock.restore();
    await applyAiSetting();
    assert.equal(await drain(nextAiJob), "idle");

    await retryAiProcessing(file.id);
    assert.equal(await drain(nextAiJob), "idle");
    assert.deepEqual([(await aiJob(file.id)).status, (await aiJob(file.id)).attempts], ["COMPLETED", 1]);
    await assert.rejects(retryAiProcessing("missing"), { status: 404 });
});

test("a job in progress without a start time is picked up", async () => {
    const file = await add("a.md", "Text");
    await prisma.fileAiProcessing.update({ where: { fileId: file.id }, data: { status: "PROCESSING", startedAt: null } });
    assert.equal(await drain(nextAiJob), "idle");
    assert.equal((await aiJob(file.id)).status, "COMPLETED");
});
