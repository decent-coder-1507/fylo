import prisma from "../../lib/db/prisma";
import { readStoredFile, withStorage } from "../../lib/telegram/stored-file";
import { globalContentExtractorRegistry } from "./content-extractors/registry";
import { ContentExtractionResult } from "./content-extractors/content-extractor";
import { TextContentExtractor } from "./content-extractors/text.extractor";

export type ExtractionOutcome =
    | { supported: true; extraction: ContentExtractionResult }
    | { supported: false; reason: string };

/** This runs inside the server and holds the content in memory. */
const MAX_BYTES = 50 * 1024 * 1024;
/** Text extraction keeps the first 100 KB, and a character takes up to 4 bytes. */
const TEXT_BYTES_NEEDED = 400 * 1024 + 1;

/** Downloads stored content, then delegates to a format-specific extractor. */
export async function extractFileContent(
    fileId: string, mimeType: string | null, fileName: string, size: number | null,
): Promise<ExtractionOutcome> {
    const extractor = globalContentExtractorRegistry.getExtractor(mimeType, fileName);
    if (!extractor) {
        return { supported: false, reason: `No content extractor is registered for ${mimeType || "unknown"} (${fileName})` };
    }

    // The start of a text file is enough. Other formats can only be read whole.
    const isText = extractor instanceof TextContentExtractor;
    if (!isText && (size ?? 0) > MAX_BYTES) {
        return { supported: false, reason: `Files over ${MAX_BYTES / 1024 / 1024} MB are not analysed` };
    }

    const file = await prisma.file.findUniqueOrThrow({ where: { id: fileId }, include: withStorage });
    const parts: Buffer[] = [];
    let bytesRead = 0;
    for await (const part of readStoredFile(file)) {
        parts.push(part);
        bytesRead += part.length;
        if (isText && bytesRead >= TEXT_BYTES_NEEDED) break;
    }

    const extraction = await extractor.extract({ fileName, mimeType, buffer: Buffer.concat(parts) });
    return extraction ? { supported: true, extraction } : { supported: false, reason: "The content is not text" };
}
