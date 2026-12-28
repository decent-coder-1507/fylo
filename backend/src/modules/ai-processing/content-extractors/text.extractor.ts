import path from "path";
import { decodeText } from "../../previews/decode-text";
import { ContentExtractionContext, ContentExtractionResult, ContentExtractor } from "./content-extractor";

const TEXT_EXTENSIONS = new Set([
    ".md", ".markdown", ".json", ".txt", ".log", ".csv", ".tsv", ".js", ".jsx", ".ts", ".tsx",
    ".html", ".htm", ".css", ".py", ".go", ".rs", ".java", ".cpp", ".c", ".h", ".cs",
    ".sh", ".bash", ".yaml", ".yml", ".xml", ".sql", ".ini", ".toml", ".php", ".rb",
    ".swift", ".kt", ".scala", ".gradle",
]);
const MAX_TEXT_CHARS = 100 * 1024;

export class TextContentExtractor implements ContentExtractor {
    public readonly name = "text-content";

    public canExtract(mimeType: string | null, fileName: string): boolean {
        const extension = path.extname(fileName).toLowerCase();
        const mime = (mimeType || "").toLowerCase();
        return TEXT_EXTENSIONS.has(extension) || mime.startsWith("text/") || mime === "application/json";
    }

    public async extract(context: ContentExtractionContext): Promise<ContentExtractionResult | null> {
        const decoded = decodeText(context.buffer)?.replace(/\r\n?/g, "\n");
        if (decoded === undefined) return null;

        const truncated = decoded.length > MAX_TEXT_CHARS;
        // Indentation carries meaning in YAML and Python, so only the ends of lines are trimmed
        const text = decoded.slice(0, MAX_TEXT_CHARS).split("\n").map((line) => line.trimEnd()).join("\n").trimEnd();

        return {
            text,
            truncated,
            metadata: { extractor: this.name },
        };
    }
}
