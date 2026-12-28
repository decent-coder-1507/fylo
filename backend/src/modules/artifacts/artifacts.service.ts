import prisma from "../../lib/db/prisma";

export interface ProjectSummary {
    projectName: string;
    buildsCount: number;
    filesCount: number;
    latestVersion: string | null;
    latestBranch: string | null;
    latestCommit: string | null;
    latestEnv: string | null;
    updatedAt: Date;
    tags: string[];
}

/** Every project with its newest file's details. Files with the same version, commit, branch and environment are one build. */
export const listProjects = () => prisma.$queryRaw<ProjectSummary[]>`
    SELECT * FROM (
        SELECT DISTINCT ON (file."projectName")
            file."projectName", totals."buildsCount", totals."filesCount", file."projectVersion" AS "latestVersion",
            file."branchName" AS "latestBranch", file."commitHash" AS "latestCommit", file."buildEnv" AS "latestEnv",
            file."createdAt" AS "updatedAt", file.tags
        FROM "File" AS file
        JOIN (
            SELECT "projectName", count(*)::int AS "filesCount",
                   count(DISTINCT ("projectVersion", "commitHash", "branchName", "buildEnv"))::int AS "buildsCount"
            FROM "File" WHERE "projectName" IS NOT NULL AND "deletedAt" IS NULL GROUP BY "projectName"
        ) AS totals USING ("projectName")
        WHERE file."deletedAt" IS NULL
        ORDER BY file."projectName", file."createdAt" DESC, file.id
    ) AS projects ORDER BY "updatedAt" DESC`;

export const listProjectFiles = (projectName: string) =>
    prisma.file.findMany({
        where: { projectName: { equals: projectName, mode: "insensitive" }, deletedAt: null },
        orderBy: { createdAt: "desc" },
    });

export const listTags = () => prisma.$queryRaw<{ name: string; count: number }[]>`
    SELECT tag AS name, count(*)::int AS count FROM "File", unnest(tags) AS tag WHERE "deletedAt" IS NULL GROUP BY tag ORDER BY count DESC, tag`;
