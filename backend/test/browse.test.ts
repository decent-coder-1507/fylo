// What the web app asks for: listings, names, downloads and status. On a real Postgres.
import "./postgres.ts";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { pg, prisma } from "./postgres.ts";

const { install, tg, TOKEN } = await import("./fakes.ts");
const { client } = await install();
const { largeFile, newFolder, upload } = await import("./helpers.ts");
const app = (await import("../src/app.ts")).default;

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
after(async () => { server.close(); await pg.close(); });

const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const auth = { Authorization: `Bearer ${TOKEN}` };
const api = async (method: string, path: string, body?: object) => {
    const response = await fetch(`${base()}/api${path}`, { method, headers: { ...auth, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
};
const addFiles = (folderId: string | null, files: [name: string, size?: number | null][]) =>
    prisma.file.createMany({ data: files.map(([name, size = 1], i) => ({ name, size, folderId, telegramMessageId: 1000 + i })) });

test("a folder shows one level of paths at a time", async () => {
    const { id } = await newFolder("Site");
    await addFiles(id, [["index.html", 10], ["assets/app.js", 20], ["assets/css/a.css", 30], ["assets/css/b.css", 40], ["100%_a.txt", 5], ["100xya.txt", 5]]);

    const top = (await api("GET", `/folders/${id}/entries`)).body;
    assert.deepEqual(top.folders.map(({ name, path, fileCount, bytes }: any) => ({ name, path, fileCount, bytes })), [{ name: "assets", path: "assets/", fileCount: 3, bytes: 90 }]);
    assert.deepEqual(top.items.map((f: any) => f.path), ["100%_a.txt", "100xya.txt", "index.html"]);
    assert.deepEqual([top.total, top.totalBytes, top.nextCursor], [6, 110, null]);

    const assets = (await api("GET", `/folders/${id}/entries?path=assets/`)).body;
    assert.deepEqual(assets.folders.map((f: any) => f.path), ["assets/css/"]);
    assert.deepEqual(assets.items.map((f: any) => [f.name, f.path, f.folder.id]), [["app.js", "assets/app.js", id]]);

    const found = (await api("GET", `/folders/${id}/entries?path=assets/&q=CSS`)).body;
    assert.deepEqual(found.items.map((f: any) => f.name), ["a.css", "b.css"], "a search looks at every level");
    assert.equal((await api("GET", `/folders/${id}/entries?q=${encodeURIComponent("%_")}`)).body.total, 1, "wildcards are plain text");
    assert.deepEqual((await api("GET", `/folders/${id}/entries?q=${encodeURIComponent("' OR 1=1 --")}`)).body.items, []);
});

test("pages neither repeat nor skip files, whatever they are sorted by and while files are added", async () => {
    const { id } = await newFolder("Many");
    await addFiles(id, Array.from({ length: 23 }, (_, i) => [`f${i % 7}-${i}.txt`, i % 5 === 0 ? null : i % 3]));
    for (const order of ["sort=name", "sort=size&dir=desc", "sort=date", "sort=date&dir=desc", "sort=nonsense"]) {
        const seen: string[] = [];
        let cursor = "";
        do {
            const { status, body } = await api("GET", `/folders/${id}/entries?${order}&limit=5${cursor && `&cursor=${cursor}`}`);
            assert.equal(status, 200, JSON.stringify(body));
            seen.push(...body.items.map((f: any) => f.id));
            cursor = body.nextCursor ?? "";
            if (order === "sort=name" && seen.length === 5) await addFiles(id, [["a-new.txt"]]);
        } while (cursor);
        assert.equal(new Set(seen).size, seen.length, `${order} repeats files`);
        assert.ok(seen.length >= 23, `${order} skips files`);
    }
    assert.equal((await api("GET", `/folders/${id}/entries?cursor=nonsense`)).status, 400);
});

test("files outside folders have a listing of their own", async () => {
    await addFiles(null, [["loose.txt", 7]]);
    const { body } = await api("GET", "/folders/none/entries");
    assert.ok(body.items.some((f: any) => f.name === "loose.txt" && f.folder === null));
    assert.equal((await api("GET", "/folders/none?files=false")).body.fileCount, body.total);
    assert.equal((await api("GET", "/folders/unknown/entries")).status, 404);
});

test("renaming a file keeps names safe and unique", async () => {
    const { id } = await newFolder("Names");
    const [a] = [await upload("a.txt", Buffer.from("a"), id), await upload("b.txt", Buffer.from("b"), id)];
    const renamed = await api("PATCH", `/files/${a.id}`, { path: "docs/новый a.txt" });
    assert.deepEqual([renamed.status, renamed.body.name, renamed.body.path], [200, "новый a.txt", "docs/новый a.txt"]);
    assert.deepEqual((({ status, body }) => [status, body.code])(await api("PATCH", `/files/${a.id}`, { path: "b.txt" })), [409, "NAME_TAKEN"]);
    for (const path of ["", " ", "../x", "a/../b", "/x", "x/", "a//b", "a\\b", "a\nb", "./x", null, 5]) {
        assert.equal((await api("PATCH", `/files/${a.id}`, { path })).status, 400, JSON.stringify(path));
    }
});

test("renaming a folder renames its channel first", async () => {
    const { id } = await newFolder("Before");
    const titles: string[] = [];
    const { invoke } = client as any;
    (client as any).invoke = async (request: any) => { titles.push(request.title); };
    try {
        assert.equal((await api("PATCH", `/folders/${id}`, { name: " After " })).body.name, "After");
        assert.deepEqual(titles, ["After"]);
        (client as any).invoke = async () => { throw new Error("no connection"); };
        assert.equal((await api("PATCH", `/folders/${id}`, { name: "Never" })).status, 500);
    } finally {
        (client as any).invoke = invoke;
    }
    assert.equal((await prisma.folder.findUniqueOrThrow({ where: { id } })).name, "After");
});

test("a download can start anywhere in a file", async () => {
    const data = largeFile(6);
    const file = await upload("video.mp4", data);
    const get = (headers: object = {}, path = `/api/files/${file.id}/download`) => fetch(base() + path, { headers: { ...auth, ...headers } });

    const full = await get();
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    const etag = full.headers.get("etag")!;
    await full.arrayBuffer();

    const MB = 1024 * 1024;
    for (const [start, end] of [[0, 1], [10 * MB - 3, 10 * MB + 3], [10 * MB, 10 * MB + 1], [data.length - 5, data.length], [5, data.length]]) {
        const res = await get({ Range: `bytes=${start}-${end - 1}` });
        assert.equal(res.status, 206);
        assert.equal(res.headers.get("content-range"), `bytes ${start}-${end - 1}/${data.length}`);
        assert.ok(Buffer.from(await res.arrayBuffer()).equals(data.subarray(start, end)), `${start}-${end}`);
    }
    assert.equal((await get({ Range: `bytes=${data.length}-` })).status, 416);
    const changed = await get({ Range: "bytes=0-0", "If-Range": '"another"' });
    assert.equal(changed.status, 200);
    await changed.arrayBuffer();
    assert.equal((await get({ Range: "bytes=0-0", "If-Range": etag })).status, 206);

    const small = await upload("small.txt", Buffer.from("0123456789"));
    assert.equal(await (await get({ Range: "bytes=-3" }, `/api/files/${small.id}/download`)).text(), "789");
});

test("a download link opens one file and nothing else", async () => {
    const [mine, other] = [await upload("mine.txt", Buffer.from("mine")), await upload("other.txt", Buffer.from("other"))];
    const { url } = (await api("POST", `/files/${mine.id}/download-link`, {})).body;
    assert.equal(await (await fetch(base() + url)).text(), "mine");

    const ticket = new URL(url, base()).searchParams.get("ticket")!;
    const [expires, signature] = ticket.split(".");
    for (const path of [
        `/files/${other.id}/download?ticket=${ticket}`, `/files/${mine.id}?ticket=${ticket}`, `/files?ticket=${ticket}`,
        `/files/${mine.id}/download?ticket=${Number(expires) + 1}.${signature}`, `/files/${mine.id}/download?ticket=x`,
        `/files/${mine.id}/download?ticket=`, `/files/${mine.id}/download`,
    ]) {
        assert.equal((await fetch(`${base()}/api${path}`)).status, 401, path);
    }
});

test("content that could run scripts is never shown on Fylo's address", async () => {
    const show = async (name: string, mimeType: string) => {
        const file = await upload(name, Buffer.from("<script>alert(1)</script>"));
        await prisma.file.update({ where: { id: file.id }, data: { mimeType } });
        const res = await fetch(`${base()}/api/files/${file.id}/download?inline=true`, { headers: auth });
        assert.equal(res.headers.get("x-content-type-options"), "nosniff");
        return [res.headers.get("content-disposition")!.split(";")[0], res.headers.get("content-type")];
    };
    assert.deepEqual(await show("a.html", "text/html"), ["attachment", "text/html"]);
    assert.deepEqual(await show("a.svg", "image/svg+xml"), ["attachment", "image/svg+xml"]);
    assert.deepEqual(await show("a.png", "image/png"), ["inline", "image/png"]);
    assert.deepEqual(await show("a.bin", "text/html\r\nx: y"), ["attachment", "application/octet-stream"]);
});

test("dropping an unfinished upload removes the parts it sent, and only those", async () => {
    const folder = await newFolder("Dropped");
    await upload("keep.txt", Buffer.from("keep"), folder.id);
    const channel = tg.get(String(folder.telegramId))!;
    const session = (await api("POST", "/uploads/sessions", { fileName: "big.bin", size: 11 * 1024 * 1024, folderId: folder.id })).body;
    const form = new FormData();
    form.append("chunk", new Blob([new Uint8Array(1024 * 1024)]), "part");
    assert.equal((await fetch(`${base()}/api/uploads/sessions/${session.id}/chunks/1`, { method: "POST", headers: auth, body: form })).status, 200);
    assert.equal(channel.size, 2);

    assert.equal((await api("DELETE", `/uploads/sessions/${session.id}`)).status, 200);
    assert.equal(channel.size, 1);
    assert.equal((await api("GET", `/uploads/sessions/${session.id}`)).status, 404);

    const done = await prisma.uploadSession.findFirstOrThrow({ where: { fileName: "keep.txt" } });
    assert.equal((await api("DELETE", `/uploads/sessions/${done.id}`)).status, 409);
});

test("the overview counts shared bytes once, and the status notices changes", async () => {
    const before = [(await api("GET", "/overview")).body, (await api("GET", "/status")).body];
    const data = Buffer.alloc(5000, 3);
    await upload("one.bin", data);
    await upload("two.bin", data);
    const after = [(await api("GET", "/overview?recent=2")).body, (await api("GET", "/status")).body];
    assert.equal(after[0].totals.files - before[0].totals.files, 2);
    assert.equal(after[0].totals.bytes - before[0].totals.bytes, 5000);
    assert.deepEqual(after[0].recentFiles.map((f: any) => f.name).sort(), ["one.bin", "two.bin"]);
    assert.notEqual(after[1].revision, before[1].revision);
    assert.equal((await api("GET", "/status")).body.revision, after[1].revision);
    assert.equal(after[1].limits.partBytes, 10 * 1024 * 1024);
});

test("a project's builds are counted, not its files", async () => {
    const build = (version: string, commitHash: string | null, names: string[], day: number) =>
        prisma.file.createMany({ data: names.map((name, i) => ({ name, telegramMessageId: 5000 + i, projectName: "shop", projectVersion: version, commitHash, tags: ["web", version], createdAt: new Date(2026, 0, day) })) });
    await build("1.0", "aaa", ["a", "b", "c"], 1);
    await build("1.1", null, ["a", "b"], 2);

    const [project] = (await api("GET", "/artifacts/projects")).body;
    assert.deepEqual([project.projectName, project.buildsCount, project.filesCount, project.latestVersion], ["shop", 2, 5, "1.1"]);
    assert.equal((await api("GET", "/artifacts/projects/SHOP/versions")).body.length, 5);
    assert.deepEqual((await api("GET", "/artifacts/tags")).body, [{ name: "web", count: 5 }, { name: "1.0", count: 3 }, { name: "1.1", count: 2 }]);
});
