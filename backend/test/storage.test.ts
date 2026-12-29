import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { db, photos, tg } from "./fakes.ts";
import { largeFile, messageCount, newFolder, read, upload } from "./helpers.ts";

const { deleteFileForever } = await import("../src/modules/files/files.service.ts");
const { globalPreviewManager } = await import("../src/modules/previews/preview.manager.ts");
const { globalProcessorRegistry } = await import("../src/modules/previews/processors/registry.ts");

test("text files keep their name and bytes", async () => {
    const text = Buffer.from("# Notes\n" + "Some text that compresses well. ".repeat(100));
    const file = await upload("README.md", text);
    assert.equal(file.name, "README.md");
    assert.ok((await read(file.id)).equals(text));
});

test("images keep their exact bytes", async () => {
    for (const name of ["photo.png", "photo.jpg", "photo.JPEG"]) {
        const image = Buffer.from(`image data for ${name}`.repeat(50));
        assert.ok((await read((await upload(name, image)).id)).equals(image), name);
    }
});

test("an empty file is kept, although Telegram refuses it", async () => {
    const file = await upload(".gitkeep", Buffer.alloc(0));
    assert.equal((await read(file.id)).length, 0);
    await deleteFileForever(file.id, {});
    assert.ok(!db.file.some((f) => f.id === file.id));
});

test("a duplicate in another folder is its own copy", async () => {
    const a = await newFolder("A");
    const b = await newFolder("B");
    const photo = Buffer.alloc(5000, 1);
    const unrelated = Buffer.alloc(5000, 2);
    await upload("photo.png", photo, a.id);
    const neighbour = await upload("tax.png", unrelated, b.id); // Same message ID as photo.png, other channel

    const copy = await upload("photo-copy.png", photo, b.id);
    assert.ok((await read(copy.id)).equals(photo));

    await deleteFileForever(copy.id, {});
    assert.ok((await read(neighbour.id)).equals(unrelated));
});

test("a duplicate in the same folder reuses the stored bytes, and deleting it keeps the original", async () => {
    const folder = await newFolder("Same");
    const photo = Buffer.alloc(5000, 3);
    const original = await upload("photo.png", photo, folder.id);
    const stored = messageCount();

    const copy = await upload("photo-again.png", photo, folder.id);
    assert.equal(messageCount(), stored);

    await deleteFileForever(copy.id, {});
    assert.ok((await read(original.id)).equals(photo));
});

test("a duplicate of a large file is complete and outlives the original", async () => {
    const folder = await newFolder("Large");
    const video = largeFile(4);
    const original = await upload("video.mp4", video, folder.id);
    const copy = await upload("video-copy.mp4", video, folder.id);
    assert.ok((await read(copy.id)).equals(video));

    await deleteFileForever(original.id, {});
    assert.ok((await read(copy.id)).equals(video));

    const stored = messageCount();
    await deleteFileForever(copy.id, {});
    assert.equal(stored - messageCount(), 2, "deleting the last copy frees every part");
});

test("a broken duplicate from an older version is not reused and can be deleted safely", async () => {
    const a = await newFolder("Old A");
    const b = await newFolder("Old B");
    const data = Buffer.alloc(6000, 6);
    const neighbour = await upload("keep.png", Buffer.alloc(5000, 5), b.id);
    const source = await upload("source.png", data, a.id);
    // Older versions copied the message ID across folders, where it belongs to another file
    db.file.push({ ...source, id: "legacy", folderId: b.id, telegramMessageId: neighbour.telegramMessageId });
    db.uploadSession.push({ id: "legacy-session", fileId: "legacy", deduplicated: true, plan: { metadata: { checksum: source.checksum } } });

    const again = await upload("source-again.png", data, b.id);
    assert.ok((await read(again.id)).equals(data));

    await deleteFileForever("legacy", {});
    assert.ok((await read(neighbour.id)).equals(Buffer.alloc(5000, 5)));
});

test("deleting a broken record never deletes a message in a private conversation", async () => {
    tg.set("private", new Map([[5000, Buffer.from("from a friend")]]));
    db.file.push({ id: "stray", name: "photo.png", size: 5000, telegramMessageId: 5000, folderId: null, isChunked: false, tags: [] });
    await deleteFileForever("stray", {});
    assert.ok(tg.get("private")!.has(5000));
    assert.ok(!db.file.some((f) => f.id === "stray"));
});

test("in Saved Messages, only a photo sent when the file was recorded is deleted", async () => {
    const image = Buffer.from("re-encoded image");
    photos.add(image);
    const saved = tg.get("me") ?? tg.set("me", new Map()).get("me")!;
    for (const [id, createdAt, deleted] of [[7001, new Date("2025-01-01"), false], [7002, new Date(), true]] as const) {
        saved.set(id, image);
        db.file.push({ id: `photo-${id}`, name: "me.jpg", size: 99, telegramMessageId: id, folderId: null, isChunked: false, tags: [], createdAt });
        await deleteFileForever(`photo-${id}`, {});
        assert.equal(saved.has(id), !deleted);
    }
});

test("deleting a broken record leaves a message that isn't the file's", async () => {
    const folder = await newFolder("Unrecorded");
    const file = await upload("mine.bin", Buffer.alloc(700, 7), folder.id);
    const channel = tg.get(String(folder.telegramId))!;
    channel.set(file.telegramMessageId, Buffer.from("posted by hand"));
    await deleteFileForever(file.id, {});
    assert.ok(channel.has(file.telegramMessageId));
});

test("a file name can't make the preview worker write outside its folder", async (t) => {
    const file = await upload("photo.png", Buffer.from("x"));
    db.file.find((f) => f.id === file.id).name = "../../../escaped.png";
    let localPath = "";
    t.mock.method(globalProcessorRegistry.getProcessor("image/png", "photo.png")!, "process", async (context: any) => {
        localPath = context.localPath;
        return {};
    });
    await globalPreviewManager.processFilePreview(file.id);
    assert.ok(localPath.startsWith(path.resolve("uploads") + path.sep), localPath);
});
