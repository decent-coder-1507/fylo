import { fork } from "child_process";
import { fileURLToPath } from "url";

const SCRIPT = fileURLToPath(new URL("./pdf-process.mjs", import.meta.url));
const LIMITS = { seconds: 60, memoryBytes: 1024 ** 3 };

export interface PdfDetails {
    pageCount: number;
    title?: string;
    author?: string;
    creator?: string;
}

/**
 * Reads a PDF in a separate process. pdf.js can be busy for minutes and a small PDF can unpack to gigabytes, which in
 * this process would stop the server, even on another thread. This way only the one PDF fails.
 */
function runPdfTask<T>(task: string, source: string | Uint8Array, options: object, limits: typeof LIMITS): Promise<T> {
    return new Promise((resolve, reject) => {
        const child = fork(SCRIPT, [JSON.stringify({ task, options, limits })], {
            execArgv: [],
            // It works on files from anywhere, so it is not given the server's keys
            env: { SystemRoot: process.env.SystemRoot },
            serialization: "advanced",
            stdio: ["ignore", "ignore", "inherit", "ipc"],
        });
        const startedAt = Date.now();
        child.once("message", (answer: { result: T; error?: string }) => {
            answer.error ? reject(new Error(answer.error)) : resolve(answer.result);
        });
        child.once("error", reject);
        child.once("exit", () => {
            const isLate = Date.now() - startedAt >= limits.seconds * 1000;
            reject(new Error(isLate
                ? `The PDF took longer than ${limits.seconds} seconds to read`
                : "The PDF needs too much memory or is damaged"));
        });
        child.send(source, (error) => error && reject(error));
    });
}

/** Draws the first page as a PNG that fits the preview. */
export const renderFirstPage = (localPath: string, limits = LIMITS) =>
    runPdfTask<{ image: Uint8Array; metadata: PdfDetails & { width: number; height: number } }>("renderFirstPage", localPath, {}, limits);

/** Reads the text of the first pages, up to a number of characters. */
export const readPdfText = (pdf: Uint8Array, maxChars: number, limits = LIMITS) =>
    runPdfTask<{ text: string; truncated: boolean; metadata: PdfDetails & { extractedPages: number } }>("readText", pdf, { maxChars }, limits);
