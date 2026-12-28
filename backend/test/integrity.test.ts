import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import zlib from "node:zlib";
import { blake3 } from "hash-wasm";
import { db, install, photos, tg } from "./fakes.ts";
import { largeFile, newFolder, read, upload } from "./helpers.ts";

const { checkFiles, repairFile } = await import("../src/modules/files/files.integrity.ts");
const { findOwnMessages } = await import("../src/lib/telegram/stored-file.ts");

const channelOf = (folder: any) => tg.get(String(folder.telegramId))!;
const statusOf = async (id: string, deep = false) => (await checkFiles([id], deep))[0].status;
/** A duplicate as older versions recorded it: the original's message ID, in the wrong folder and without parts. */
const oldDuplicate = (original: any, id: string, folderId: string) => {
    db.file.push({ ...original, id, folderId, isChunked: false, totalChunks: 1 });
    db.uploadSession.push({ id: `${id}-session`, fileId: id, deduplicated: true, plan: {} });
    return id;
};

test("healthy files pass both checks", async () => {
    const folder = await newFolder("Healthy");
    const ids = [
        (await upload("a.txt", Buffer.from("a"), folder.id)).id,
        (await upload("empty", Buffer.alloc(0), folder.id)).id,
        (await upload("large.bin", largeFile(1), folder.id)).id,
        (await upload("loose.png", Buffer.from("not in a folder"))).id,
    ];
    for (const deep of [false, true]) {
        const results = await checkFiles(ids, deep);
        assert.deepEqual(results.map((r) => r.status), ["ok", "ok", "ok", "ok"]);
    }
});

test("an old duplicate that points at another folder's file is repaired without touching that file", async () => {
    const [a, b] = [await newFolder("A"), await newFolder("B")];
    const data = Buffer.alloc(6000, 6);
    const original = await upload("source.png", data, a.id);
    const neighbour = await upload("tax.png", Buffer.alloc(5000, 5), b.id);
    const id = oldDuplicate(original, "cross-folder", b.id);

    assert.equal(await statusOf(id), "damaged");
    assert.equal((await repairFile(id)).repaired, true);
    assert.ok((await read(id)).equals(data));
    assert.ok((await read(neighbour.id)).equals(Buffer.alloc(5000, 5)));
    assert.ok((await read(original.id)).equals(data));
});

test("an old duplicate of a large file gets its missing parts back", async () => {
    const [folder, other] = [await newFolder("Parts"), await newFolder("Parts elsewhere")];
    const data = largeFile(2);
    const original = await upload("video.mp4", data, folder.id);

    for (const target of [folder, other]) {
        const id = oldDuplicate(original, `parts-${target.id}`, target.id);
        assert.notEqual(await statusOf(id), "ok");
        assert.equal((await repairFile(id)).repaired, true);
        assert.ok((await read(id)).equals(data));
    }
});

test("a file of the right size with the wrong content is found only by the deep check", async () => {
    const folder = await newFolder("Same size");
    const file = await upload("a.bin", Buffer.alloc(3000, 1), folder.id);
    channelOf(folder).set(file.telegramMessageId, Buffer.alloc(3000, 9));

    assert.equal(await statusOf(file.id), "ok");
    assert.equal(await statusOf(file.id, true), "damaged");
});

test("damage without another copy is reported, nothing is deleted, and uploading again fixes it", async () => {
    const folder = await newFolder("Photos");
    const data = Buffer.from("original pixels".repeat(100));
    const file = await upload("cat.png", data, folder.id);
    const reencoded = Buffer.from("re-encoded pixels");
    photos.add(reencoded);
    channelOf(folder).set(file.telegramMessageId, reencoded);

    const result = await repairFile(file.id);
    assert.equal(result.status, "damaged");
    assert.equal(result.repaired, false);
    assert.match(result.detail!, /re-encoded/);
    assert.ok((await read(file.id)).equals(reencoded), "the copy that is left can still be opened");

    const again = await upload("cat.png", data, folder.id);
    assert.ok((await read(again.id)).equals(data), "a damaged file must not be reused as a duplicate");
    assert.equal((await repairFile(file.id)).repaired, true);
    assert.ok((await read(file.id)).equals(data));
});

test("an intact file with a wrong recorded size is corrected without storing it again", async () => {
    const folder = await newFolder("Wrong size only");
    const text = Buffer.from("this content was right all along");
    const file = await upload("notes.txt", text, folder.id);
    db.file.find((f) => f.id === file.id).size = 5;
    const messages = [...channelOf(folder).keys()];

    assert.equal(await statusOf(file.id), "damaged");
    assert.equal((await repairFile(file.id)).repaired, true);
    assert.equal(await statusOf(file.id, true), "ok");
    assert.ok((await read(file.id)).equals(text));
    assert.deepEqual([...channelOf(folder).keys()], messages);
});

test("a wrong recorded size is corrected from the intact copy", async () => {
    const folder = await newFolder("Wrong size");
    const text = Buffer.from("same content, wrong size on record");
    const good = await upload("good.txt", text, folder.id);
    const id = oldDuplicate({ ...good, size: 5, telegramMessageId: 999_999 }, "wrong-size", folder.id);

    assert.equal(await statusOf(id), "missing");
    assert.equal((await repairFile(id)).repaired, true);
    assert.equal(db.file.find((f) => f.id === id).size, text.length);
    assert.ok((await read(id)).equals(text));
});

test("a file with only some of its parts recorded is never served as complete", async () => {
    const file = await upload("partial.bin", largeFile(6));
    db.fileChunk = db.fileChunk.filter((c) => c.fileId !== file.id || c.chunkIndex === 0);
    assert.equal(await statusOf(file.id), "damaged");
    await assert.rejects(read(file.id), /Only 10485760 of 12582912 bytes/);
});

test("losing the connection during a repair is an error, not a lost file", async () => {
    const [a, b] = [await newFolder("Good copy"), await newFolder("Bad copy")];
    const original = await upload("report.pdf", Buffer.alloc(4000, 8), a.id);
    const id = oldDuplicate(original, "offline", b.id);
    const { client } = await install();
    const download = client.downloadMedia;
    client.downloadMedia = async () => { throw new Error("connection lost"); };
    try {
        await assert.rejects(repairFile(id), /connection lost/);
    } finally {
        client.downloadMedia = download;
    }
    assert.equal((await repairFile(id)).repaired, true);
});

test("a file deleted in Telegram is missing, not damaged", async () => {
    const folder = await newFolder("Deleted");
    const file = await upload("gone.txt", Buffer.from("gone"), folder.id);
    channelOf(folder).delete(file.telegramMessageId);

    assert.equal(await statusOf(file.id), "missing");
    await assert.rejects(read(file.id), /no longer in Telegram/);
});

/** A text file as older versions stored it: as .gz, with the details of the uploaded file in the upload's plan. */
async function oldCompressedFile(folderId: string, text: Buffer) {
    const packed = zlib.gzipSync(text);
    const file = await upload("README.md.gz", packed, folderId);
    const session = db.uploadSession.find((s) => s.fileId === file.id);
    session.plan = {
        ...session.plan,
        compression: { algorithm: "gzip" },
        originalMetadata: { name: "README.md", size: text.length, mimeType: "text/markdown", checksum: await blake3(text) },
    };
    return { file, packed, plan: session.plan };
}

test("a text file stored as .gz by an older version gets its name and content back", async () => {
    const folder = await newFolder("Compressed");
    const text = Buffer.from("# Notes\n".repeat(200));
    const { file, packed } = await oldCompressedFile(folder.id, text);

    assert.equal(await statusOf(file.id), "compressed");
    assert.equal((await repairFile(file.id)).repaired, true);
    assert.equal(await statusOf(file.id, true), "ok");
    assert.equal(db.file.find((f) => f.id === file.id).name, "README.md");
    assert.ok((await read(file.id)).equals(text));
    assert.ok(![...channelOf(folder).values()].some((message) => message.equals(packed)), "the .gz message is removed");
});

test("a damaged .gz file is repaired even after the only good copy was unpacked", async () => {
    const [folder, other] = [await newFolder("Unpacked first"), await newFolder("Damaged duplicate")];
    const text = Buffer.from("# Order\n".repeat(300));
    const { file, plan } = await oldCompressedFile(folder.id, text);
    const duplicates = [folder, other].map(({ id }) => {
        const duplicate = oldDuplicate(db.file.find((f) => f.id === file.id), `packed-${id}`, id);
        db.uploadSession.find((s) => s.fileId === duplicate).plan = plan;
        return duplicate;
    });

    assert.equal((await repairFile(file.id)).repaired, true);
    // Only the original is unpacked now. Lose the .gz message as well, so nothing else holds the content.
    for (const id of duplicates) {
        const record = db.file.find((f) => f.id === id);
        record.telegramMessageId = 999_999;
        assert.equal(await statusOf(id), "missing");
        assert.equal((await repairFile(id)).repaired, true);
        assert.equal(await statusOf(id, true), "ok");
        assert.equal(record.name, "README.md");
        assert.ok((await read(id)).equals(text));
    }
});

test("the .gz is kept when Telegram stores the unpacked file wrong", async () => {
    const folder = await newFolder("Bad store");
    const text = Buffer.from("# Keep me\n".repeat(200));
    const { file, packed } = await oldCompressedFile(folder.id, text);
    const { client } = await install();
    const send = client.sendFile;
    client.sendFile = async (target: any, options: any) => {
        const message = await send(target, options);
        channelOf(folder).set(message.id, Buffer.alloc(text.length, 1));
        return message;
    };
    try {
        await assert.rejects(repairFile(file.id), /did not store "README\.md" correctly/);
    } finally {
        client.sendFile = send;
    }
    assert.ok((await read(file.id)).equals(packed));
    assert.equal(db.file.find((f) => f.id === file.id).name, "README.md.gz");
});

test("a deleted channel does not hide the state of other files or stop their repair", async () => {
    const [good, gone] = [await newFolder("Still here"), await newFolder("Deleted in Telegram")];
    const data = Buffer.from("kept in two folders");
    const [healthy, lost] = [await upload("a.txt", data, good.id), await upload("a.txt", data, gone.id)];
    const broken = oldDuplicate({ ...healthy, telegramMessageId: 999_999 }, "needs-a-copy", good.id);
    const { client } = await install();
    const getMessages = client.getMessages;
    client.getMessages = async (peer: any, options: any) => {
        if (String(peer.channelId) === String(gone.telegramId)) throw Object.assign(new Error("400: CHANNEL_INVALID"), { errorMessage: "CHANNEL_INVALID", code: 400 });
        return getMessages(peer, options);
    };
    try {
        const checks = await checkFiles([healthy.id, lost.id]);
        assert.equal(checks.find(({ id }) => id === healthy.id)!.status, "ok");
        assert.equal(checks.find(({ id }) => id === lost.id)!.status, "missing");
        const result = await repairFile(lost.id);
        assert.equal(result.repaired, false);
        assert.match(result.detail!, /channel was deleted/);
        assert.equal((await repairFile(broken)).repaired, true);
        await assert.rejects(read(lost.id), /channel was deleted/);
    } finally {
        client.getMessages = getMessages;
    }
});

test("a record that points at a message without a file, or at another picture, is not trusted", async () => {
    const file = await upload("cat.png", Buffer.from("my cat"));
    const { client } = await install();
    const getMessages = client.getMessages;
    const answerWith = (message: object) => { client.getMessages = async () => [{ id: file.telegramMessageId, date: 1, ...message }]; };
    try {
        answerWith({ media: { webpage: {} } });
        assert.equal(await statusOf(file.id), "damaged");
        answerWith({ media: { photo: {} }, buf: Buffer.from("a private photo") });
        await assert.rejects(read(file.id), /points at another picture/);
    } finally {
        client.getMessages = getMessages;
    }
});

test("a second, later record of a re-encoded picture can be read, but is not a reason to delete it", async () => {
    const first = await upload("dog.png", Buffer.from("my dog"));
    const stored = db.file.find((f) => f.id === first.id);
    const later = { ...stored, id: "later", createdAt: new Date(Date.now() + 86_400_000) };
    const unrelated = { ...later, id: "unrelated", checksum: "of something else" };
    db.file.push(later, unrelated);
    const reencoded = Buffer.from("re-encoded dog");
    photos.add(reencoded);
    tg.get("me")!.set(first.telegramMessageId, reencoded);

    assert.ok((await read("later")).equals(reencoded));
    await assert.rejects(read("unrelated"), /points at another picture/);
    assert.deepEqual(await findOwnMessages(later), []);
    assert.deepEqual(await findOwnMessages(stored), [first.telegramMessageId]);
});

test("a .gz file the user made is left alone", async () => {
    const file = await upload("backup.gz", zlib.gzipSync("mine"));
    assert.equal(await statusOf(file.id), "ok");
    assert.equal((await repairFile(file.id)).repaired, false);
    assert.equal(db.file.find((f) => f.id === file.id).name, "backup.gz");
});

test("repairs leave no temporary files behind", () => {
    const left = fs.existsSync("uploads/tmp") ? fs.readdirSync("uploads/tmp") : [];
    assert.deepEqual(left, []);
});
