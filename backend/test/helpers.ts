import fs from "node:fs";
import path from "node:path";
import { install, tg } from "./fakes.ts";

await install();
const { uploadFile } = await import("../src/modules/uploads/uploads.service.ts");
const { readStoredFile, withStorage } = await import("../src/lib/telegram/stored-file.ts");
const prisma = (globalThis as any).prismaGlobal;
const { createFolderService } = await import("../src/modules/folders/folders.service.ts");

let uploads = 0;

/** Uploads through the real pipeline, from a temporary file with the original name, as the server does. */
export const upload = async (name: string, data: Buffer, folderId?: string) => {
    const dir = path.resolve("incoming", String(++uploads));
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, path.basename(name));
    fs.writeFileSync(filePath, data);
    const { file } = await uploadFile({ filePath, originalName: name, mimeType: "application/octet-stream", folderId });
    return file as any;
};

export const read = async (id: string) => {
    const parts: Buffer[] = [];
    const file = await prisma.file.findUnique({ where: { id }, include: withStorage });
    for await (const part of readStoredFile(file)) parts.push(part);
    return Buffer.concat(parts);
};
export const newFolder = (name: string) => createFolderService(name) as Promise<any>;
export const messageCount = () => [...tg.values()].reduce((total, channel) => total + channel.size, 0);

/** Files over 10 MB are stored in 10 MB parts, so this one has two. */
export const largeFile = (seed: number) => {
    const data = Buffer.alloc(12 * 1024 * 1024, seed);
    for (let i = 0; i < data.length; i += 4096) data[i] = (i / 4096) % 251;
    return data;
};
