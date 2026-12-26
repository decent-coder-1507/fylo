// Finding files by name and by meaning, and asking questions about them.
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { pg, prisma } from "./postgres.ts";

const { aiConfig, globalAiService, saveEmbedding } = await import("../src/modules/ai/index.ts");
const { searchFilesService } = await import("../src/modules/search/search.service.ts");
const { chatService } = await import("../src/modules/chat/chat.service.ts");

const ai = globalAiService as any;
let embeds: any[] = [];
let questions: string[] = [];
let messageId = 0;

/** A record as the worker leaves it. Closeness 1 means the vector is the same as that of every query. */
const addFile = async (name: string, { closeness = 0, text = null as string | null, status = "COMPLETED" as any, ...fields } = {} as any) => {
    const file = await prisma.file.create({
        data: { name, telegramMessageId: ++messageId, ...fields, aiProcessing: { create: { status, extractedText: text } } },
    });
    await saveEmbedding(file.id, [closeness, Math.sqrt(1 - closeness ** 2), ...Array(766).fill(0)]);
    return file;
};
const names = async (query: string, options = {}) => (await searchFilesService({ query, ...options })).files.map((file) => file.name);

beforeEach(async () => {
    await pg.exec('TRUNCATE "File", "Folder", "UploadSession" CASCADE');
    aiConfig.geminiApiKey = "test";
    embeds = [];
    questions = [];
    ai.embed = async (options: any) => { embeds.push(options); return { values: [1, ...Array(767).fill(0)] }; };
    ai.generateStructured = async (_: string, { prompt }: any) => {
        questions.push(prompt);
        return { data: { answer: "Yes", confidence: "high", citations: [] } };
    };
});
after(async () => {
    await prisma.$disconnect();
    await pg.close();
});

test("matches by name come first, best name first, in every mode and without an AI key", async () => {
    await addFile("release-notes.md", { closeness: 1 });
    await addFile("app-release-2.4.1.apk.sha256");
    await addFile("app-release-2.4.1.apk", { status: "SKIPPED" });
    await addFile("old/my-app-release-2.4.1.apk");
    const byName = ["app-release-2.4.1.apk", "app-release-2.4.1.apk.sha256", "old/my-app-release-2.4.1.apk"];

    for (const mode of [undefined, "semantic", "hybrid"]) {
        assert.deepEqual(await names("App-Release-2.4.1.apk", { mode }), [...byName, "release-notes.md"], mode);
    }
    assert.deepEqual(await names("app-release-2.4.1.apk", { mode: "keyword" }), byName);
    aiConfig.geminiApiKey = "";
    assert.deepEqual(await names("app-release-2.4.1.apk"), byName);
});

test("words are found in any order, in a path, and in a build's details", async () => {
    await addFile("site/assets/main.css");
    await addFile("main.css.map");
    await addFile("app.apk", { projectName: "payments", projectVersion: "2.4.1", buildEnv: "production", tags: ["android"] });
    await addFile("100%_done.txt");
    aiConfig.geminiApiKey = "";
    assert.deepEqual(await names("main.css"), ["site/assets/main.css", "main.css.map"]);
    assert.deepEqual(await names("css main assets"), ["site/assets/main.css"]);
    assert.deepEqual(await names("production payments 2.4.1"), ["app.apk"]);
    assert.deepEqual(await names("android"), ["app.apk"]);
    assert.deepEqual(await names("%_"), ["100%_done.txt"]);
    assert.deepEqual(await names("\\"), []);
});

test("names are still found when the search by meaning fails, without waiting for more attempts", async (t) => {
    t.mock.method(console, "error", () => {});
    await addFile("invoice.pdf");
    ai.embed = async (options: any) => { embeds.push(options); throw new Error("overloaded"); };
    const found = await searchFilesService({ query: "invoice" });
    assert.deepEqual([found.mode, found.count], ["keyword", 1]);
    assert.deepEqual([embeds.length, embeds[0].attempts], [1, 1]);
    assert.ok(embeds[0].timeoutMs <= 5000);
});

test("results leave out the text of the files, and there is a limit to how many there are", async () => {
    await addFile("a.txt", { text: "A long secret", closeness: 1 });
    const { files } = await searchFilesService({ query: "a.txt" });
    assert.equal(files.length, 1);
    assert.ok(!JSON.stringify(files).includes("secret"));

    await prisma.file.createMany({ data: Array.from({ length: 120 }, (_, i) => ({ name: `log-${i}.txt`, telegramMessageId: 1000 + i })) });
    assert.equal((await searchFilesService({ query: "log", limit: 100_000 })).count, 100);
});

test("a question sends a limited amount of text, shared between the files", async () => {
    for (let i = 0; i < 20; i++) await addFile(`log${i}.txt`, { text: `Log ${i} `.padEnd(100 * 1024, "x"), closeness: 1 - i / 100 });
    await chatService({ query: "What failed?" });
    await chatService({ query: "What failed?", limit: 1000 });
    const files = questions.map((question) => question.match(/File Name: \S+/g));
    assert.deepEqual(files.map((list) => list?.length), [5, 10]);
    assert.equal(files[0]![0], "File Name: log0.txt", "the closest file comes first");
    for (const question of questions) assert.ok(question.length < 110 * 1024, `${question.length} characters`);
    assert.match(questions[0], /only the start of the file/);
});

test("a question about one file needs no search, and none is asked about a file without text", async () => {
    const guide = await addFile("guide.md", { text: "Deploy on Friday" });
    await prisma.fileEmbedding.deleteMany();
    assert.equal((await chatService({ query: "When?", fileId: guide.id })).answer, "Yes");
    assert.match(questions[0], /Deploy on Friday/);

    const build = await addFile("app.apk", { status: "SKIPPED" });
    const waiting = await addFile("new.md", { status: "PENDING" });
    assert.match((await chatService({ query: "When?", fileId: build.id })).answer, /no text/);
    assert.match((await chatService({ query: "When?", fileId: waiting.id })).answer, /not been read yet/);
    assert.deepEqual([questions.length, embeds.length], [1, 0]);
});
