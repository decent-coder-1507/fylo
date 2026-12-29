import { Prisma } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { summarize, summaryFields } from "../files/file-summary";
import { findFolder } from "./folders.repository";

/** Stands for the files that are in no folder. */
const NO_FOLDER = "none";
const MAX_PAGE_SIZE = 200;

const SORT_KEYS = {
    name: Prisma.sql`lower(name)`,
    size: Prisma.sql`coalesce(size, -1)`,
    date: Prisma.sql`"createdAt"`,
};
type SortKey = keyof typeof SORT_KEYS;

export interface EntriesQuery {
    /** Shows the files below this path, such as "assets/". */
    path?: string;
    /** Finds files at any depth below the path by name. */
    search?: string;
    sort?: string;
    descending?: boolean;
    cursor?: string;
    limit?: number;
}

type Position = [value: string | number, id: string];

function readCursor(cursor: string): Position {
    try {
        const position = JSON.parse(Buffer.from(cursor, "base64url").toString());
        if (["string", "number"].includes(typeof position[0]) && typeof position[1] === "string") return position as Position;
    } catch { /* Not one of ours */ }
    throw new HttpError(400, "This page address is not valid. Open the folder again.");
}
const writeCursor = (position: Position) => Buffer.from(JSON.stringify(position)).toString("base64url");
const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

export async function requireFolderOrNone(id: string) {
    if (id === NO_FOLDER) return null;
    const folder = await findFolder(id);
    if (!folder) throw new HttpError(404, "Folder not found");
    return folder;
}

/** A folder with its totals, without listing its files. */
export async function describeFolder(id: string) {
    const folder = await requireFolderOrNone(id);
    const { _count, _sum } = await prisma.file.aggregate({ where: { folderId: folder?.id ?? null, deletedAt: null }, _count: true, _sum: { size: true } });
    return { ...(folder ?? { id: NO_FOLDER, name: "Not in a folder" }), fileCount: _count, bytes: _sum.size ?? 0 };
}

/**
 * One level of a folder: the folders its paths imply, and one page of files.
 * Pages continue after the last file shown, so files added meanwhile can't repeat or hide others.
 */
export async function listFolderEntries(folderId: string, query: EntriesQuery) {
    const folder = await requireFolderOrNone(folderId);
    const path = query.path ? `${query.path.replace(/\/+$/, "")}/` : "";
    const limit = Math.min(query.limit ?? 100, MAX_PAGE_SIZE);
    const sort: SortKey = query.sort && query.sort in SORT_KEYS ? (query.sort as SortKey) : "name";
    const key = SORT_KEYS[sort];

    const rest = Prisma.sql`substr(name, ${path.length + 1}::int)`;
    const inFolder = folder ? Prisma.sql`"folderId" = ${folder.id}` : Prisma.sql`"folderId" IS NULL`;
    const below = Prisma.sql`${inFolder} AND "deletedAt" IS NULL AND starts_with(name, ${path})`;
    const shown = query.search
        ? Prisma.sql`${below} AND ${rest} ILIKE ${`%${escapeLike(query.search)}%`}`
        : Prisma.sql`${below} AND position('/' in ${rest}) = 0`;

    const direction = query.descending ? Prisma.sql`DESC` : Prisma.sql`ASC`;
    const compare = query.descending ? Prisma.sql`<` : Prisma.sql`>`;
    let after = Prisma.empty;
    if (query.cursor) {
        const [value, id] = readCursor(query.cursor);
        const typed = { name: Prisma.sql`${String(value)}`, size: Prisma.sql`${Number(value)}::int`, date: Prisma.sql`${String(value)}::timestamp` }[sort];
        after = Prisma.sql`AND (${key}, id) ${compare} (${typed}, ${id})`;
    }

    const [page, folders, [totals]] = await Promise.all([
        prisma.$queryRaw<{ id: string; position: string | number }[]>`
            SELECT id, ${sort === "date" ? Prisma.sql`"createdAt"::text` : key} AS position FROM "File"
            WHERE ${shown} ${after} ORDER BY ${key} ${direction}, id ${direction} LIMIT ${limit + 1}`,
        query.cursor || query.search ? undefined : prisma.$queryRaw<{ name: string; fileCount: number; bytes: number; changedAt: Date }[]>`
            SELECT entry AS name, count(*)::int AS "fileCount", coalesce(sum(size), 0)::float8 AS bytes, max("createdAt") AS "changedAt"
            FROM (SELECT split_part(${rest}, '/', 1) AS entry, size, "createdAt" FROM "File"
                  WHERE ${below} AND position('/' in ${rest}) > 0) AS nested
            GROUP BY entry ORDER BY lower(entry), entry`,
        prisma.$queryRaw<{ total: number; totalBytes: number }[]>`
            SELECT count(*)::int AS total, coalesce(sum(size), 0)::float8 AS "totalBytes" FROM "File" WHERE ${query.search ? shown : below}`,
    ]);

    const ids = page.slice(0, limit).map((row) => row.id);
    const files = new Map((await prisma.file.findMany({ where: { id: { in: ids } }, select: summaryFields })).map((file) => [file.id, file]));
    const last = page.length > limit ? page[limit - 1] : undefined;
    return {
        ...(folders && { folders: folders.map((entry) => ({ ...entry, path: `${path}${entry.name}/` })) }),
        items: ids.flatMap((id) => files.get(id) ?? []).map(summarize),
        ...totals,
        nextCursor: last ? writeCursor([last.position, last.id]) : null,
    };
}
