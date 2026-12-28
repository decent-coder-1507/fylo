import path from "path";
import sharp from "sharp";
import { renderFirstPage } from "../pdf/read-pdf";
import { PreviewProcessor } from "../previews.processor";
import { PreviewContext, PreviewResult } from "../previews.types";

/**
 * Preview processor specialized in handling PDF documents.
 * Extracts page count and metadata, and generates a first-page preview and thumbnail.
 */
export class PDFPreviewProcessor implements PreviewProcessor {
    readonly name = "pdf-processor";

    public canProcess(mimeType: string, fileName: string): boolean {
        return mimeType.toLowerCase() === "application/pdf" || path.extname(fileName).toLowerCase() === ".pdf";
    }

    public async process({ localPath }: PreviewContext): Promise<PreviewResult> {
        const { image, metadata } = await renderFirstPage(localPath);
        const thumbnail = sharp(image).resize({ width: 200, height: 200, fit: "inside", withoutEnlargement: true });
        return {
            thumbnail: { buffer: await thumbnail.jpeg({ quality: 80 }).toBuffer(), mimeType: "image/jpeg" },
            preview: { buffer: await sharp(image).jpeg({ quality: 85 }).toBuffer(), mimeType: "image/jpeg" },
            metadata,
        };
    }
}
