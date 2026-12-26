// A real Postgres, inside this process, with the real migrations. For tests of anything the in-memory
// database in fakes.ts can't show: SQL, cascades and job queries. Import helpers.ts and src dynamically after it.
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@prisma/client";
import { PrismaPGlite } from "pglite-prisma-adapter";
import "./fakes.ts";

const migrations = new URL("../src/lib/db/migrations/", import.meta.url);

export const pg = await PGlite.create();
for (const name of fs.readdirSync(migrations).sort()) {
    if (name.includes(".")) continue;
    await pg.exec(fs.readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8"));
}

export const prisma = new PrismaClient({ adapter: new PrismaPGlite(pg) });
(globalThis as any).prismaGlobal = prisma;
