import assert from "node:assert/strict";
import { test } from "node:test";
import { createUploadQueue, PART_BYTES, type Upload, type UploadSession, type UploadTransport } from "../src/lib/upload-queue.ts";

const MB = 1024 * 1024;
const folder = { id: "folder", name: "Builds" };
const file = (size: number, name = "app.zip", lastModified = 1) => new File([new Uint8Array(size)], name, { lastModified });
const answer = (status: number, code?: string) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { error: "refused", code } } });

/** A server that keeps its sessions in memory. `fail` can make a part fail. */
function setUp(fail: (index: number, attempt: number) => Error | undefined = () => undefined) {
  const sessions = new Map<string, UploadSession>();
  const sent: number[] = [];
  const deleted: string[] = [];
  let saved: Upload[] = [];
  let attempts = 0;
  const transport: UploadTransport = {
    checksum: async (content) => `checksum of ${content.size}`,
    createSession: async ({ size }) => {
      const chunks = Array.from({ length: Math.ceil(size / PART_BYTES) }, (_, index) => ({
        index, offset: index * PART_BYTES, size: Math.min(PART_BYTES, size - index * PART_BYTES), status: "pending" as const,
      }));
      const session = { id: `session-${sessions.size + 1}`, plan: { chunks } };
      sessions.set(session.id, session);
      return session;
    },
    getSession: async (id) => {
      const session = sessions.get(id);
      if (!session) throw answer(404);
      return session;
    },
    deleteSession: async (id) => {
      if (sessions.get(id)?.fileId) throw answer(409);
      deleted.push(id);
    },
    sendWhole: async (_id, content, onProgress) => {
      onProgress(content.size);
      return { id: "file", deduplicated: false };
    },
    sendPart: async (id, index) => {
      const error = fail(index, ++attempts);
      if (error) throw error;
      sent.push(index);
      sessions.get(id)!.plan.chunks[index].status = "completed";
    },
    verify: async () => ({ id: "file", deduplicated: false }),
    wait: async () => {},
    save: (uploads) => { saved = uploads; },
  };
  const queue = createUploadQueue(transport);
  const only = () => queue.store.getState().uploads[0];
  const reach = async (status: Upload["status"]) => {
    for (let i = 0; i < 1000 && only()?.status !== status; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(only()?.status, status, only()?.note);
  };
  return { queue, sessions, sent, deleted, only, reach, saved: () => saved, add: (size: number) => queue.add([{ file: file(size), path: "app.zip" }], folder, 100 * MB) };
}

test("a large file is sent in parts, and is done only when the server has checked it", async () => {
  const { add, reach, sent, only, saved } = setUp();
  add(25 * MB);
  await reach("done");
  assert.deepEqual(sent, [0, 1, 2]);
  assert.deepEqual([only().fileId, only().progress], ["file", 1]);
  assert.deepEqual(saved(), []);
});

test("a lost connection is tried again, and a refusal is not", async () => {
  const lost = setUp((_index, attempt) => (attempt === 2 ? new Error("Network Error") : undefined));
  lost.add(25 * MB);
  await lost.reach("done");
  assert.deepEqual(lost.sent, [0, 1, 2]);

  let tries = 0;
  const refused = setUp(() => { tries++; return answer(400); });
  refused.add(25 * MB);
  await refused.reach("failed");
  assert.equal(tries, 1);
});

test("a paused upload goes on without sending a part twice", async () => {
  const { queue, add, reach, sent, only } = setUp((index) => { if (index === 0) queue.pause(only().key); return undefined; });
  add(25 * MB);
  await reach("paused");
  assert.deepEqual(sent, [0]);
  queue.resume(only().key);
  await reach("done");
  assert.deepEqual(sent, [0, 1, 2]);
});

test("after the page was closed, only the same file can go on", async () => {
  const { queue, sessions, reach, only, sent, add } = setUp((index, attempt) => (index === 1 && attempt === 2 ? answer(400) : undefined));
  add(25 * MB);
  await reach("failed");
  const before = { ...only() };
  queue.cancel(only().key);
  assert.ok(sessions.has(before.sessionId!));

  await queue.restore([before]);
  assert.equal(only().status, "interrupted");
  await queue.resumeWith(only().key, file(24 * MB));
  assert.equal(only().status, "interrupted");
  await queue.resumeWith(only().key, file(25 * MB));
  await reach("done");
  assert.deepEqual(sent, [0, 1, 2]);
});

test("uploads that never started are remembered too, and many can be chosen again at once", async () => {
  const first = setUp();
  const names = Array.from({ length: 6 }, (_, index) => `dist/${index}.js`);
  const chosen = names.map((path, index) => ({ path, file: file(10 + index, path.slice(5)) }));
  first.queue.add(chosen, folder, 100 * MB);
  const saved = first.saved();
  assert.equal(saved.length, 6);

  const second = setUp();
  await second.queue.restore(saved.map((upload) => ({ ...upload, sessionId: undefined })));
  const statuses = () => second.queue.store.getState().uploads.map(({ status }) => status);
  assert.deepEqual(statuses(), Array(6).fill("interrupted"));
  assert.equal(second.saved().length, 6);

  assert.equal(second.queue.resumeWithMany([...chosen.slice(0, 5).map((entry) => entry.file), file(15, "5.js", 2)]), 5);
  for (let i = 0; i < 1000 && statuses().filter((status) => status === "done").length < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(statuses(), [...Array(5).fill("done"), "interrupted"]);
  const { discardInterrupted } = second.queue;
  discardInterrupted();
  assert.equal(statuses().length, 5);
});

test("a file is never stored under the name of another one that looks the same", async () => {
  const { queue, sent } = setUp();
  const old = (path: string): Upload => ({ key: path, path, size: 4, lastModified: 1, folderId: null, folderName: "", status: "waiting", progress: 0 });
  await queue.restore([old("arm64/sha.txt"), old("x86/sha.txt"), old("x86/other.txt")]);
  assert.equal(queue.resumeWithMany([file(4, "sha.txt"), file(4, "other.txt")]), 1);
  const [arm, x86] = queue.store.getState().uploads;
  await queue.resumeWith(arm.key, file(4, "sha.txt"));
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(queue.store.getState().uploads.map(({ status }) => status), ["interrupted", "interrupted", "done"]);
  assert.match(x86.note!, /can't tell/);
  assert.deepEqual(sent, []);
});

test("a small file can only go on with the same file", async () => {
  const { queue, only, reach } = setUp();
  const old: Upload = { key: "x", path: "docs/report.txt", size: 4, lastModified: 1, folderId: null, folderName: "", status: "failed", progress: 0 };
  await queue.restore([old]);
  await queue.resumeWith(only().key, file(4, "other.bin"));
  assert.equal(only().status, "interrupted");
  await queue.resumeWith(only().key, file(4, "report.txt", 2));
  assert.equal(only().status, "interrupted");
  await queue.resumeWith(only().key, file(4, "report.txt"));
  await reach("done");
});

test("pausing during the last part doesn't leave a finished upload pausing", async () => {
  const { queue, add, reach, only } = setUp((index) => { if (index === 2) queue.pause(only().key); return undefined; });
  add(25 * MB);
  await reach("done");
  assert.equal(only().pausing, false);
});

test("a cancel that comes too late says that the file is stored", async () => {
  const { queue, add, reach, only, sessions } = setUp((index) => {
    if (index < 2) return undefined;
    // The server finishes at the same moment
    sessions.get(only().sessionId!)!.fileId = "file";
    queue.cancel(only().key);
    return undefined;
  });
  add(25 * MB);
  await reach("done");
  assert.equal(only().fileId, "file");
  assert.match(only().note!, /already stored/);
});

test("cancelling before the server has answered leaves no empty upload there", async () => {
  const { queue, add, only, deleted, sessions, sent } = setUp();
  add(4);
  queue.cancel(only().key);
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(deleted, [...sessions.keys()]);
  assert.equal(sessions.size, 1);
  assert.deepEqual(sent, []);
  assert.equal(only(), undefined);
});

test("nothing continues from an upload whose file was deleted", async () => {
  const { queue, sessions, reach, only, add } = setUp((_index, attempt) => (attempt === 1 ? answer(409, "FILE_DELETED") : undefined));
  add(25 * MB);
  await reach("failed");
  assert.equal(only().sessionId, undefined);
  queue.resume(only().key);
  await reach("done");
  assert.equal(sessions.size, 2);

  const old = { ...only(), status: "paused" as const, sessionId: "session-1" };
  sessions.get("session-1")!.status = "COMPLETED";
  queue.clearFinished();
  await queue.restore([old]);
  assert.equal(only(), undefined);
});

test("cancelling removes the parts that are stored, and a file that is too large is never sent", async () => {
  const { queue, add, reach, only, deleted, sent } = setUp((index) => { if (index === 0) queue.pause(only().key); return undefined; });
  add(25 * MB);
  await reach("paused");
  queue.cancel(only().key);
  assert.deepEqual(deleted, ["session-1"]);

  add(101 * MB);
  assert.deepEqual([only().status, only().refused, sent.length], ["failed", true, 1]);
});
