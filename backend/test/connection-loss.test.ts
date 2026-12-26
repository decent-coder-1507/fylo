// The app's own database client on a real Postgres, with a connection that can be lost at any statement.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import pgDriver from "pg";
import { pg } from "./postgres.ts";

type Loss = "before" | "after" | undefined;
let lose: (sql: string) => Loss = () => undefined;
let failedConnects = 0;
const text = new Proxy({}, { get: () => (value: unknown) => value });

const query = async (request: any, values?: any[]) => {
    const sql: string = typeof request === "string" ? request : request.text;
    const loss = lose(sql);
    if (loss === "before") throw new Error("Connection terminated unexpectedly");
    const result: any = await pg.query(sql, values ?? request.values ?? [], { rowMode: "array", parsers: text as any });
    if (loss === "after") throw new Error("Connection terminated unexpectedly");
    const rows = result.rows.map((row: any[]) => row.map((value, i) =>
        value === null || !request.types ? value : request.types.getTypeParser(result.fields[i].dataTypeID, "text")(value)));
    return { rows, fields: result.fields, rowCount: result.affectedRows ?? rows.length };
};
const connection = { query, on() {}, once() {}, removeListener() {}, release() {} };
pgDriver.Pool.prototype.connect = async function () {
    if (failedConnects > 0) {
        failedConnects--;
        throw new Error("Connection terminated due to connection timeout");
    }
    return connection;
} as any;
pgDriver.Pool.prototype.query = async function (this: any, ...args: any[]) { return (await this.connect()).query(...args); } as any;

delete (globalThis as any).prismaGlobal;
const prisma = (await import("../src/lib/db/prisma.ts")).default;
after(() => pg.close());
afterEach(() => { lose = () => undefined; });

/** Loses the connection at the first matching statement only. */
const loseOnce = (pattern: RegExp, when: Loss) => {
    let done = false;
    lose = (sql) => {
        if (done || !pattern.test(sql)) return undefined;
        done = true;
        return when;
    };
};
const newFile = (name: string) => prisma.file.create({ data: { name, telegramMessageId: 1, chunks: { create: [{ chunkIndex: 0, telegramMessageId: 1 }] } } });

test("a transaction that loses its connection changes nothing", async () => {
    const file = await newFile("whole");
    loseOnce(/^DELETE FROM "public"."FileChunk"/, "before");
    await assert.rejects(prisma.$transaction([
        prisma.fileChunk.deleteMany({ where: { fileId: file.id } }),
        prisma.file.update({ where: { id: file.id }, data: { telegramMessageId: 2 } }),
    ]));
    const now = await prisma.file.findUniqueOrThrow({ where: { id: file.id }, include: { chunks: true } });
    assert.equal(now.telegramMessageId, 1);
    assert.equal(now.chunks.length, 1);
});

test("a write is never sent twice", async () => {
    loseOnce(/^INSERT INTO "public"."Folder"/, "after");
    await assert.rejects(prisma.folder.create({ data: { name: "once", telegramId: 5n } }));
    assert.equal(await prisma.folder.count({ where: { name: "once" } }), 1);
});

test("a read is repeated", async () => {
    await newFile("read me");
    loseOnce(/^SELECT/, "before");
    assert.equal(await prisma.file.count({ where: { name: "read me" } }), 1);
});

test("opening a connection is repeated, also for a write", async () => {
    failedConnects = 2;
    await newFile("late");
    assert.equal(await prisma.file.count({ where: { name: "late" } }), 1);
});
