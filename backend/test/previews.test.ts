// Previews of images and text, and what happens to them when files are copied, deleted or interrupted.
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import sharp from "sharp";
import { pg, prisma } from "./postgres.ts";

const { TOKEN } = await import("./fakes.ts");
const { upload } = await import("./helpers.ts");
const { deleteFileForever } = await import("../src/modules/files/files.service.ts");
const { nextPreview, removeOldDownloads } = await import("../src/modules/jobs/worker.ts");
const { retryPreview } = await import("../src/modules/previews/previews.service.ts");
const { globalProcessorRegistry } = await import("../src/modules/previews/processors/registry.ts");
const { client } = await import("../src/lib/telegram/client.ts");
const app = (await import("../src/app.ts")).default;

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const get = (url: string, method = "GET") =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${url}`, { method, headers: { Authorization: `Bearer ${TOKEN}` } });

const drain = async () => {
    for (let i = 0; i < 50; i++) {
        const result = await nextPreview();
        if (result !== "worked") return result;
    }
    throw new Error("the worker never finished");
};
const preview = (fileId: string) => prisma.filePreview.findUniqueOrThrow({ where: { fileId } });
const imageOf = (background: string) => sharp({ create: { width: 40, height: 30, channels: 3, background } });
const storedImages = () => fs.readdirSync("uploads/previews", { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
const temporaryFiles = () => fs.existsSync("uploads/tmp") ? fs.readdirSync("uploads/tmp") : [];

/** A 24-bit BMP. sharp can't write one. */
function bmp(width: number, height: number): Buffer {
    const row = Math.ceil((width * 3) / 4) * 4;
    const image = Buffer.alloc(54 + row * height, 200);
    image.fill(0, 0, 54);
    image.write("BM");
    image.writeUInt32LE(image.length, 2);
    image.writeUInt32LE(54, 10);
    image.writeUInt32LE(40, 14);
    image.writeInt32LE(width, 18);
    image.writeInt32LE(height, 22);
    image.writeUInt16LE(1, 26);
    image.writeUInt16LE(24, 28);
    return image;
}

beforeEach(async () => {
    await pg.exec('TRUNCATE "File", "Folder", "UploadSession" CASCADE');
    fs.rmSync("uploads/previews", { recursive: true, force: true });
    fs.mkdirSync("uploads/previews", { recursive: true });
});
after(async () => {
    server.close();
    await prisma.$disconnect();
    await pg.close();
});

test("image formats that browsers can't show get a preview, from the extension alone", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="red"/></svg>';
    const files = [
        await upload("scan.tif", await imageOf("red").tiff().toBuffer()),
        await upload("photo.avif", await imageOf("blue").avif().toBuffer()),
        await upload("old.bmp", bmp(40, 30)),
        await upload("logo.svg", Buffer.from(svg)),
    ];
    assert.equal(await drain(), "idle");
    for (const file of files) {
        const done = await preview(file.id);
        assert.deepEqual([done.status, (done.metadata as any).width, (done.metadata as any).height], ["COMPLETED", 40, 30], file.name);
        assert.ok(done.thumbnailUrl);
        assert.equal(Boolean(done.previewUrl), file.name !== "logo.svg", "browsers show SVG themselves");
    }
});

test("UTF-16 text is shown, and a file that only claims to be text is not", async () => {
    const written = await upload("build.log.txt", Buffer.from("\ufeffBuild failed\r\n", "utf16le"));
    const shown = await get(`/files/${written.id}/preview/content`);
    assert.equal((await shown.json() as any).content, "Build failed\r\n");

    const binary = await upload("data.txt", Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7) % 256)));
    assert.equal((await get(`/files/${binary.id}/preview/content`)).status, 415);
});

test("everything the AI found out is returned, but not the text it read", async () => {
    const file = await upload("a.ts", Buffer.from("const a = 1;"));
    const result = { category: "Code", programmingLanguage: "TypeScript", technologies: ["Node.js"] };
    await prisma.fileAiProcessing.upsert({
        where: { fileId: file.id },
        create: { fileId: file.id, status: "COMPLETED", result, extractedText: "secret" },
        update: { status: "COMPLETED", result, extractedText: "secret" },
    });
    const answer = await (await get(`/files/${file.id}/preview`)).json() as any;
    assert.deepEqual(answer.aiProcessing.result, result);
    assert.ok(!JSON.stringify(answer).includes("secret"));
});

test("a preview that is in progress without a start time is picked up", async () => {
    const file = await upload("copy.png", await imageOf("red").png().toBuffer());
    await prisma.filePreview.update({ where: { fileId: file.id }, data: { status: "PROCESSING", startedAt: null } });
    assert.equal(await drain(), "idle");
    assert.equal((await preview(file.id)).status, "COMPLETED");
});

test("a preview that failed can be tried again, with all its attempts", async (t) => {
    t.mock.method(console, "error", () => {});
    const file = await upload("a.png", await imageOf("red").png().toBuffer());
    await prisma.filePreview.update({ where: { fileId: file.id }, data: { status: "FAILED", attempts: 3, lastAttemptAt: new Date(), error: "outage" } });
    assert.equal(await drain(), "idle");
    assert.equal((await preview(file.id)).status, "FAILED");

    const waiting = await retryPreview(file.id);
    assert.deepEqual([waiting.status, waiting.attempts, waiting.error], ["PENDING", 0, null]);
    await drain();
    assert.equal((await preview(file.id)).status, "COMPLETED");
    await assert.rejects(retryPreview("missing"), { status: 404 });
});

test("the web app can start a failed preview again, and gets pictures from this server only", async () => {
    const file = await upload("a.bmp", bmp(8, 8));
    await prisma.filePreview.update({ where: { fileId: file.id }, data: { status: "FAILED", attempts: 3 } });
    const response = await get(`/files/${file.id}/preview/retry`, "POST");
    assert.deepEqual([response.status, (await response.json()).status], [200, "PENDING"]);

    await prisma.filePreview.update({
        where: { fileId: file.id }, data: { status: "COMPLETED", previewUrl: "https://pictures.example.com/a.webp", thumbnailUrl: "https://pictures.example.com/t.webp" },
    });
    const { previewUrl, thumbnailUrl } = await (await get(`/files/${file.id}/preview`)).json();
    assert.ok(previewUrl.endsWith(`/api/files/${file.id}/preview/content`));
    assert.ok(thumbnailUrl.endsWith(`/api/files/${file.id}/preview/thumbnail`));
});

test("a file's images are deleted with it, once no copy uses them", async () => {
    const image = await imageOf("green").tiff().toBuffer();
    const original = await upload("a.tif", image);
    await drain();
    const copy = await upload("b.tif", image);
    assert.equal((await preview(copy.id)).thumbnailUrl, (await preview(original.id)).thumbnailUrl);
    assert.equal(storedImages().length, 2);

    await deleteFileForever(original.id, {});
    assert.equal(storedImages().length, 2, "the copy still uses them");
    await deleteFileForever(copy.id, {});
    assert.deepEqual(storedImages(), []);
});

test("a file that is deleted while its preview is made leaves no images", async (t) => {
    t.mock.method(console, "error", () => {});
    const file = await upload("a.png", await imageOf("red").png().toBuffer());
    const processor = globalProcessorRegistry.getProcessor("image/png", "a.png")!;
    t.mock.method(processor, "process", async () => {
        await deleteFileForever(file.id, {});
        return { thumbnail: { buffer: Buffer.from("x"), mimeType: "image/jpeg" } };
    });
    await drain();
    assert.deepEqual(storedImages(), []);
});

test("an interrupted download leaves nothing behind, and leftovers of older versions are removed", async (t) => {
    t.mock.method(console, "error", () => {});
    await upload("scan.pdf", Buffer.alloc(12 * 1024 * 1024, 7)); // Stored in two parts
    const original = client.downloadMedia as any;
    let downloads = 0;
    client.downloadMedia = (async (message: any) => {
        if (++downloads === 2) throw new Error("connection lost");
        return original(message);
    }) as any;
    try {
        await drain();
    } finally {
        client.downloadMedia = original;
    }
    assert.equal(downloads, 2);
    assert.deepEqual(temporaryFiles(), []);

    const leftover = path.resolve("uploads", "temp_0b8f2f60-5d6e-4c0e-9d57-0a4c5a1f7c11_1766700000000");
    fs.mkdirSync(leftover, { recursive: true });
    fs.writeFileSync(path.join(leftover, "source.pdf"), "x");
    await removeOldDownloads();
    assert.ok(!fs.existsSync(leftover));
    assert.ok(fs.existsSync("uploads/previews"));
});

test("build logs and a synced Dockerfile are shown as text", async () => {
    const { getTextFileTypeInfo } = await import("../src/modules/previews/previews.service.ts");
    assert.equal(getTextFileTypeInfo("application/octet-stream", "nightly/build.log").type, "text");
    assert.equal(getTextFileTypeInfo(null, "app/Dockerfile").type, "code");
    assert.equal(getTextFileTypeInfo("application/octet-stream", "app.apk").isText, false);
});
