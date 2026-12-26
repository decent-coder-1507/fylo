// Started by read-pdf.ts, in a process of its own. Plain JavaScript, so it starts without a TypeScript loader.
import { once } from "node:events";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { Worker } from "node:worker_threads";

/** The longest edge of a rendered page, in pixels. */
const IMAGE_SIZE = 1200;
const MAX_PAGES = 50;

const require = createRequire(import.meta.url);
const pdfjsFolder = path.dirname(require.resolve("pdfjs-dist/package.json"));

/** PostgreSQL can't store zero bytes, and refuses JSON with half a character in it. */
const clean = (text) => text.replaceAll("\0", "").toWellFormed();

async function describe(pdf) {
    // A PDF without readable details is still a readable PDF
    const { info } = await pdf.getMetadata().catch(() => ({ info: {} }));
    const text = (value) => (typeof value === "string" && value.trim() ? clean(value.trim()) : undefined);
    return { pageCount: pdf.numPages, title: text(info.Title), author: text(info.Author), creator: text(info.Creator) };
}

async function renderFirstPage(pdf) {
    const { createCanvas } = require("@napi-rs/canvas");
    const page = await pdf.getPage(1);
    const { width, height } = page.getViewport({ scale: 1 });
    // The page says how large it is, so only its shape decides the size of the image
    const viewport = page.getViewport({ scale: IMAGE_SIZE / Math.max(width, height) });
    const canvas = createCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
    await page.render({ canvas: null, canvasContext: canvas.getContext("2d"), viewport }).promise;

    return {
        image: await canvas.encode("png"),
        metadata: { ...(await describe(pdf)), width: Math.round(width), height: Math.round(height) },
    };
}

async function readText(pdf, { maxChars }) {
    let text = "";
    let pages = 0;
    while (pages < Math.min(pdf.numPages, MAX_PAGES) && text.length <= maxChars) {
        const page = await pdf.getPage(++pages);
        // Read by hand, because leaving a for loop early cancels the stream, which pdf.js can't handle
        const reader = page.streamTextContent().getReader();
        for (let part; text.length <= maxChars && !(part = await reader.read()).done;) {
            for (const { str = "", hasEOL } of part.value.items) text += str + (hasEOL ? "\n" : "");
        }
        text += "\n\n";
    }
    text = clean(text).trim();
    return {
        text: text.slice(0, maxChars),
        truncated: pages < pdf.numPages || text.length > maxChars,
        metadata: { ...(await describe(pdf)), extractedPages: pages },
    };
}

const tasks = { renderFirstPage, readText };
const { limits, task, options } = JSON.parse(process.argv[2]);

// A thread, because nothing else runs while pdf.js is busy. V8's own limit leaves out most of what a PDF unpacks to.
const watchdog = new Worker(
    `const { memoryBytes, seconds } = require("node:worker_threads").workerData;
    setInterval(() => {
        if (process.memoryUsage.rss() > memoryBytes || process.uptime() > seconds) process.kill(process.pid, "SIGKILL");
    }, 100);`,
    { eval: true, workerData: limits },
);
process.once("disconnect", () => process.exit());
const [[source]] = await Promise.all([once(process, "message"), once(watchdog, "online")]);

let answer;
try {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const pdf = await getDocument({
        data: new Uint8Array(typeof source === "string" ? await fs.readFile(source) : source),
        verbosity: 0,
        // Fonts and decoders that a PDF may expect the reader to have. The Docker image has no fonts of its own.
        standardFontDataUrl: `${path.join(pdfjsFolder, "standard_fonts")}/`,
        cMapUrl: `${path.join(pdfjsFolder, "cmaps")}/`,
        wasmUrl: `${path.join(pdfjsFolder, "wasm")}/`,
        iccUrl: `${path.join(pdfjsFolder, "iccs")}/`,
    }).promise;
    answer = { result: await tasks[task](pdf, options) };
} catch (error) {
    answer = { error: error?.name === "PasswordException" ? "The PDF is password protected" : error?.message || String(error) };
}
process.send(answer, () => process.exit());
