// In-memory Prisma and a fake Telegram, so tests run the real upload, download and delete code
// without a network, a database or an account.
import { randomUUID } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

// The app loads .env and writes uploads relative to the working directory. Leave the project
// before importing any of it, so tests can never pick up real credentials.
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "fylo-test-"));
process.chdir(workDir);
process.on("exit", () => {
    process.chdir(os.tmpdir());
    try {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
        // Windows can hold the folder a moment longer. A leftover temporary folder is not a failed test.
    }
});
export const TOKEN = "test-token-0123456789";
Object.assign(process.env, { API_ID: "1", API_HASH: "test", STORAGE_PROVIDER: "local", FYLO_ACCESS_TOKEN: TOKEN });

const B = new URL("../src/", import.meta.url).href;

export const db: Record<string, any[]> = { file: [], folder: [], fileChunk: [], filePreview: [], fileAiProcessing: [], fileEmbedding: [], uploadSession: [], shareLink: [] };
const rel = (m: string, r: any, inc: any) => {
  if (!r) return null; const o = { ...r };
  if (!inc) return o;
  if (m === "file") {
    if (inc.folder) o.folder = db.folder.find(f => f.id === r.folderId) ?? null;
    if (inc.chunks) o.chunks = db.fileChunk.filter(c => c.fileId === r.id).sort((a, b) => a.chunkIndex - b.chunkIndex);
    if (inc.preview) o.preview = db.filePreview.find(p => p.fileId === r.id) ?? null;
    if (inc.aiProcessing) o.aiProcessing = db.fileAiProcessing.find(p => p.fileId === r.id) ?? null;
    if (inc.uploadSession) o.uploadSession = db.uploadSession.find(p => p.fileId === r.id) ?? null;
  }
  if (m === "folder") {
    if (inc._count) o._count = { files: db.file.filter(f => f.folderId === r.id).length };
    if (inc.files) o.files = db.file.filter(f => f.folderId === r.id).map(f => rel("file", f, inc.files.include));
  }
  if (m === "shareLink" && inc.file) o.file = db.file.find(f => f.id === r.fileId);
  return o;
};
const match = (r: any, w: any = {}): boolean => Object.entries(w).every(([k, v]: any) => {
  if (v === undefined) return true;
  if (k === "chunks" && v.some) return db.fileChunk.some(c => c.fileId === r.id && match(c, v.some));
  if (k === "file") return db.file.some(f => f.id === r.fileId && match(f, v));
  if (k === "OR") return v.some((x: any) => match(r, x));
  if (v && typeof v === "object" && !(v instanceof Date)) {
    if ("in" in v) return v.in.includes(r[k]);
    if ("lt" in v) return r[k] < v.lt;
    if ("contains" in v) return String(r[k] ?? "").toLowerCase().includes(String(v.contains).toLowerCase());
    if ("equals" in v) return r[k] === v.equals;
    if ("has" in v) return (r[k] || []).includes(v.has);
    if ("not" in v) return r[k] !== v.not;
  }
  return typeof v === "bigint" ? BigInt(r[k]) === v : (r[k] ?? null) === v;
});
const defaults: any = { file: { tags: [], isChunked: false, totalChunks: 0 }, filePreview: { attempts: 0, maxAttempts: 3 }, fileAiProcessing: { attempts: 0, maxAttempts: 3, suggestedTags: [] }, shareLink: { useCount: 0 }, uploadSession: { deduplicated: false } };
const addRelated = (r: any, chunks: any, uploadSession?: any) => {
  for (const c of chunks?.create ?? []) db.fileChunk.push({ id: randomUUID(), fileId: r.id, ...c });
  if (uploadSession) db.uploadSession.push({ id: randomUUID(), fileId: r.id, ...uploadSession.create });
};
const set = (r: any, { chunks, ...d }: any) => {
  for (const [k, v] of Object.entries<any>(d)) if (v !== undefined) {
    const step = v && typeof v === "object" ? v.increment ?? -v.decrement : NaN;
    r[k] = Number.isNaN(step) ? v : (r[k] || 0) + step;
  }
  addRelated(r, chunks); r.updatedAt = new Date(); return r;
};
const model = (m: string) => ({
  create: async ({ data: { chunks, uploadSession, ...data } }: any) => { const r = { id: randomUUID(), token: randomUUID(), createdAt: new Date(), updatedAt: new Date(), ...defaults[m], ...data }; db[m].push(r); addRelated(r, chunks, uploadSession); return { ...r }; },
  createMany: async ({ data }: any) => { for (const row of data) await model(m).create({ data: row }); return { count: data.length }; },
  findUnique: async ({ where, include }: any) => rel(m, db[m].find(r => match(r, where)), include),
  findUniqueOrThrow: async ({ where }: any) => db[m].find(r => match(r, where)),
  findFirst: async ({ where, include }: any) => rel(m, db[m].find(r => match(r, where)), include),
  findMany: async ({ where, include, skip = 0, take, orderBy }: any = {}) => {
    let l = db[m].filter(r => match(r, where)); const o = Array.isArray(orderBy) ? orderBy[0] : orderBy;
    if (o) { const [k, d] = Object.entries<any>(o)[0]; l = [...l].sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (d === "desc" ? -1 : 1)); }
    return l.slice(skip, take ? skip + take : undefined).map(r => rel(m, r, include)); },
  count: async ({ where }: any = {}) => db[m].filter(r => match(r, where)).length,
  update: async ({ where, data }: any) => ({ ...set(db[m].find(r => match(r, where)), data) }),
  updateMany: async ({ where, data }: any) => { const l = db[m].filter(r => match(r, where)); l.forEach(r => set(r, data)); return { count: l.length }; },
  upsert: async ({ where, create, update }: any) => { const r = db[m].find(x => match(x, where)); return r ? { ...set(r, update) } : model(m).create({ data: create }); },
  delete: async ({ where }: any) => { const i = db[m].findIndex(r => match(r, where)); const [r] = db[m].splice(i, 1); if (m === "file") { for (const t of ["fileChunk", "filePreview", "fileAiProcessing", "fileEmbedding"]) db[t] = db[t].filter(c => c.fileId !== r.id); } return r; },
  deleteMany: async ({ where }: any) => { const n = db[m].length; db[m] = db[m].filter(r => !match(r, where)); return { count: n - db[m].length }; },
});
const fakePrisma: any = new Proxy({}, { get: (_, k: string) => {
  if (k === "$transaction") return async (work: any) => typeof work === "function" ? work(fakePrisma) : Promise.all(work);
  return k in db ? model(k) : async () => [];
} });
(globalThis as any).prismaGlobal = fakePrisma;

// Fake Telegram. Like the real one, each channel numbers its own messages from 1, images sent without
// forceDocument are re-encoded, and empty files are refused. Outside channels, deleting goes by an
// account-wide ID: "private" stands for the user's conversations, which share their numbers with "me".
export const tg = new Map<string, Map<number, Buffer>>();
/** Messages Telegram holds as re-encoded photos. */
export const photos = new Set<Buffer>();
/** The name and text each document was sent with. */
const labels = new Map<Buffer, { name: string; caption?: string }>();
const chan = (t: any) => t === "me" ? "me" : String(t.channelId ?? t); const box = (c: string) => tg.get(c) ?? tg.set(c, new Map()).get(c)!;
let nextChan = 1000;
export async function install() {
  const { client } = await import(B + "lib/telegram/client.ts") as any;
  client.sendFile = async (t: any, o: any) => {
    let data: Buffer = Buffer.from(o.file.buffer);
    if (data.length === 0) throw new Error("FILE_PARTS_INVALID");
    const asPhoto = !o.forceDocument && /\.(png|jpe?g)$/i.test(o.file.name);
    if (asPhoto) data = Buffer.concat([Buffer.from("re-encoded"), data.subarray(0, data.length / 2)]);
    const b = box(chan(t)); const id = Math.max(0, ...b.keys()) + 1; b.set(id, data);
    if (asPhoto) photos.add(data);
    labels.set(data, { name: o.file.name, caption: o.caption });
    return { id };
  };
  client.getMessages = async (t: any, { ids, search }: any) => {
    const messages = box(chan(t));
    if (search) ids = [...messages].filter(([, buf]) => labels.get(buf)?.caption?.includes(search)).map(([id]) => id).reverse();
    return ids.map((id: number) => {
      const buf = messages.get(id);
      const document = buf && { id: buf, size: BigInt(buf.length), attributes: [{ fileName: labels.get(buf)?.name }] };
      return buf && { id, date: Math.floor(Date.now() / 1000), media: photos.has(buf) ? { photo: {} } : { document }, buf };
    });
  };
  client.downloadMedia = async (m: any) => m.buf;
  // Files come in pieces, and the first piece is the slowest. Tests that replace downloadMedia see one call for each file.
  client.iterDownload = async function* ({ file, offset, requestSize }: any) {
    const start = Number(offset);
    const whole = start === 0 ? await client.downloadMedia({ buf: file.id }) : file.id;
    if (start === 0 && file.id.length > requestSize) await new Promise((resolve) => setTimeout(resolve, 20));
    yield whole.subarray(start, start + requestSize);
  };
  client.deleteMessages = async (t: any, ids: number[]) => {
    for (const id of ids) if (!box(chan(t)).delete(id) && t === "me") box("private").delete(id);
  };
  client.invoke = async (r: any) => r.className?.includes("CreateChannel") ? { chats: [{ id: BigInt(++nextChan), accessHash: 7n, title: r.title }] } : {};
  client.isUserAuthorized = async () => true; client.getMe = async () => ({ id: 1n, firstName: "Demo", username: "demo_user", phone: "15550100" });
  client._sender = { isConnected: () => true };
  return { client };
}
