import { File } from "@prisma/client";

type SummarizedFile = Pick<File, "id" | "name" | "size" | "mimeType" | "createdAt" | "projectName" | "projectVersion" | "commitHash"
    | "branchName" | "buildEnv" | "tags"> & { folder: { id: string; name: string } | null };

/** Which columns a summary needs. */
export const summaryFields = {
    id: true, name: true, size: true, mimeType: true, createdAt: true, projectName: true, projectVersion: true,
    commitHash: true, branchName: true, buildEnv: true, tags: true, folder: { select: { id: true, name: true } },
} as const;

/** A file as lists show it. "fylo sync" stores a file's path as its name, so the path and its last part are both given. */
export const summarize = ({ name, ...file }: SummarizedFile) => ({ ...file, name: name.slice(name.lastIndexOf("/") + 1), path: name });
