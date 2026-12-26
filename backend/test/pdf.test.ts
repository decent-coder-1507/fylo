// PDFs are read in a process of their own, so a bad one can't take the server with it.
import "./fakes.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import { GlobalFonts, PDFDocument } from "@napi-rs/canvas";
import sharp from "sharp";

const { readPdfText, renderFirstPage } = await import("../src/modules/previews/pdf/read-pdf.ts");

/** A PDF that uses Helvetica without bringing it along, as PDFs may. */
function pdf(pages: Buffer[], { box = "0 0 612 792", filter = "" } = {}): Buffer {
    const objects = [
        Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
        Buffer.from(`<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`),
        Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
        ...pages.flatMap((content, i) => [
            Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [${box}] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`),
            Buffer.concat([Buffer.from(`<< /Length ${content.length} ${filter} >>\nstream\n`), content, Buffer.from("\nendstream")]),
        ]),
    ];
    const chunks = [Buffer.from("%PDF-1.4\n")];
    const offsets: number[] = [];
    let length = chunks[0].length;
    for (const [i, object] of objects.entries()) {
        const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from("\nendobj\n")]);
        offsets.push(length);
        length += chunk.length;
        chunks.push(chunk);
    }
    chunks.push(Buffer.from(
        `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}` +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF`,
    ));
    return Buffer.concat(chunks);
}
const page = (lines: string[], leading = 16) =>
    Buffer.from(`BT /F1 12 Tf 40 740 Td ${leading} TL ${lines.map((line) => `(${line}) Tj T*`).join("\n")} ET`);
const save = (name: string, data: Buffer) => {
    const file = path.resolve(name);
    fs.writeFileSync(file, data);
    return file;
};

/** The share of a page that is dark. */
const ink = async (image: Uint8Array) => {
    const pixels = await sharp(image).greyscale().raw().toBuffer();
    return pixels.reduce((dark, value) => dark + (value < 128 ? 1 : 0), 0) / pixels.length;
};

/** The longest time in which this process could do nothing else. */
const longestPause = async (work: () => Promise<unknown>) => {
    let longest = 0;
    let last = performance.now();
    const timer = setInterval(() => {
        longest = Math.max(longest, performance.now() - last);
        last = performance.now();
    }, 10);
    await work();
    clearInterval(timer);
    return longest;
};

test("the letters of a PDF are drawn, and not empty boxes", async () => {
    const fonts = path.join(path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts");
    GlobalFonts.registerFromPath(path.join(fonts, "LiberationSans-Regular.ttf"), "Embedded");
    const withEmbeddedFont = (text: string) => {
        const document = new PDFDocument();
        const context = document.beginPage(612, 792);
        context.font = "40px Embedded";
        context.fillText(text, 60, 200);
        document.endPage();
        return document.close();
    };
    const kinds: [string, (text: string) => Buffer][] = [["embedded", withEmbeddedFont], ["standard", (text) => pdf([page([text])])]];
    for (const [kind, make] of kinds) {
        const [thin, wide] = await Promise.all(["llllllll", "MMMMMMMM"].map(async (text) => ink((await renderFirstPage(save(`${kind}-${text}.pdf`, make(text)))).image)));
        assert.ok(thin > 0, `${kind}: something is drawn`);
        assert.ok(wide > thin * 2, `${kind}: M is drawn with more ink (${wide}) than l (${thin})`);
    }
});

test("the text of a PDF keeps its lines and pages, and says when there is more", async () => {
    const document = pdf([page(["Deploy guide", "Build the app"]), page(["Second page"])]);
    const all = await readPdfText(document, 1000);
    assert.equal(all.text, "Deploy guide\nBuild the app\n\nSecond page");
    assert.deepEqual([all.truncated, all.metadata.pageCount], [false, 2]);

    const start = await readPdfText(document, 12);
    assert.deepEqual([start.text, start.truncated], ["Deploy guide", true]);
});

test("a page can claim any size", async () => {
    for (const box of ["0 0 14400 14400", "0 0 900000 900000", "0 0 14400 1"]) {
        const { image, metadata } = await renderFirstPage(save("size.pdf", pdf([page(["Poster"])], { box })));
        const { width, height } = await sharp(image).metadata();
        assert.ok(Math.max(width, height) === 1200 && Math.min(width, height) >= 1, `${box}: ${width}x${height}`);
        assert.equal(metadata.pageCount, 1);
    }
});

test("a PDF that takes too long or too much memory fails alone, while the server goes on", async () => {
    const slow = save("slow.pdf", pdf([page(Array(200_000).fill("A line of text that is drawn again and again"), 0)]));
    const bomb = save("bomb.pdf", pdf([zlib.deflateSync(Buffer.alloc(256 * 1024 * 1024, " "))], { filter: "/Filter /FlateDecode" }));
    assert.ok(fs.statSync(bomb).size < 1024 * 1024);

    const before = process.memoryUsage.rss();
    const pause = await longestPause(async () => {
        await assert.rejects(renderFirstPage(slow, { seconds: 2, memoryBytes: 1024 ** 3 }), /took longer than 2 seconds/);
        await assert.rejects(renderFirstPage(bomb, { seconds: 60, memoryBytes: 256 * 1024 * 1024 }), /too much memory/);
    });
    assert.ok(pause < 1000, `the server could do nothing for ${Math.round(pause)} ms`);
    assert.ok(process.memoryUsage.rss() - before < 200 * 1024 * 1024, "the memory was not used by the server");
    assert.equal((await readPdfText(pdf([page(["Still fine"])]), 100)).text, "Still fine");
});

test("a damaged PDF gives a clear error", async () => {
    await assert.rejects(readPdfText(Buffer.from("%PDF-1.4 nonsense"), 100), /Invalid PDF/);
});
