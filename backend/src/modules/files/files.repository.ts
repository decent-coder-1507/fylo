import { Prisma } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { ListFilesQuery } from "./files.types";

const SORTABLE = ["createdAt", "name", "size"];
const MAX_PAGE_SIZE = 200;
const ignoreCase = Prisma.QueryMode.insensitive;

const same = (value?: string) => (value ? { equals: value, mode: ignoreCase } : undefined);
const containing = (value?: string) => (value ? { contains: value, mode: ignoreCase } : undefined);

export async function findFiles(query: ListFilesQuery) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, MAX_PAGE_SIZE);
    const sortBy = SORTABLE.includes(query.sortBy ?? "") ? query.sortBy! : "createdAt";
    const sortOrder = query.sortOrder === "asc" ? "asc" : "desc";
    const tags = query.tags?.split(",").map((tag) => tag.trim()).filter(Boolean);

    const where: Prisma.FileWhereInput = {
        deletedAt: null,
        folderId: query.folderId,
        projectName: same(query.projectName),
        projectVersion: query.projectVersion,
        commitHash: same(query.commitHash),
        branchName: same(query.branchName),
        buildEnv: same(query.buildEnv),
        uploaderName: containing(query.uploaderName),
        uploaderEmail: containing(query.uploaderEmail),
        ...(tags?.length && { tags: { hasSome: tags } }),
        ...(query.search && {
            OR: [
                { name: containing(query.search) },
                { projectName: containing(query.search) },
                { commitHash: containing(query.search) },
                { branchName: containing(query.search) },
                { tags: { has: query.search } },
            ],
        }),
    };

    const [files, total] = await Promise.all([
        prisma.file.findMany({
            where,
            skip: (page - 1) * limit,
            take: limit,
            // The ID breaks ties, so a file can't be skipped or repeated between pages
            orderBy: [{ [sortBy]: sortOrder }, { id: "asc" }],
            include: { folder: true, aiProcessing: { omit: { extractedText: true } } },
        }),
        prisma.file.count({ where }),
    ]);

    return { files, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } };
}
