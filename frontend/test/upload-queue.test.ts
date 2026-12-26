import assert from "node:assert/strict";
import { test } from "node:test";
import { createUploadQueue, PART_BYTES, type Upload, type UploadSession, type UploadTransport } from "../src/lib/upload-queue.ts";

const MB = 1024 * 1024;
const folder = { id: "folder", name: "Builds" };
const file = (size: number, name = "app.zip") => new File([new Uint8Array(size)], name);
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
    deleteSession: async (id) => { deleted.push(id); },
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
