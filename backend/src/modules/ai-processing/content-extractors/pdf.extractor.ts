import { readPdfText } from "../../previews/pdf/read-pdf";
import { ContentExtractionContext, ContentExtractionResult, ContentExtractor } from "./content-extractor";

const MAX_TEXT_CHARS = 100 * 1024;

export class PdfContentExtractor implements ContentExtractor {
    public readonly name = "pdf-text";

    public canExtract(mimeType: string | null, fileName: string): boolean {
        return mimeType === "application/pdf" || fileName.toLowerCase().endsWith(".pdf");
    }

    public async extract({ buffer }: ContentExtractionContext): Promise<ContentExtractionResult> {
        const { text, truncated, metadata } = await readPdfText(buffer, MAX_TEXT_CHARS);
        return { text, truncated, metadata: { extractor: this.name, ...metadata } };
    }
}
