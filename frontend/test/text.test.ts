import assert from "node:assert/strict";
import { test } from "node:test";
import { fileKind } from "../src/lib/file-kind.ts";
import { formatBytes, formatTimeLeft, splitName, splitPath } from "../src/lib/format.ts";
import { readDownloadLimit, whyEnded } from "../src/lib/share-state.ts";

test("sizes never read as 1024 of a unit", () => {
  assert.deepEqual([1, 1023, 1536, 1024 * 1024 - 1, null].map(formatBytes), ["1 byte", "1023 bytes", "1.5 KB", "1 MB", "Unknown size"]);
});

test("names are split without losing anything", () => {
  for (const name of ["a", ".env", "app-release.apk", "отчёт 2026.pdf", "👩‍💻.txt"]) {
    const { start, end } = splitName(name);
    assert.equal(start + end, name);
  }
  assert.deepEqual(splitPath("assets/js/app.js"), { directory: "assets/js/", name: "app.js" });
});

test("a kind is found for paths and for names without an extension", () => {
  assert.deepEqual(["x/Dockerfile", "app.APK", "a.tar.gz", "README"].map(fileKind), ["code", "app", "archive", "other"]);
});

test("a download limit of 0 is refused, not taken as no limit", () => {
  assert.deepEqual(readDownloadLimit(" "), {});
  assert.deepEqual(readDownloadLimit("3"), { maxUses: 3 });
  for (const input of ["0", "-1", "1.5", "many"]) assert.ok(readDownloadLimit(input).error, input);
});

test("a link ends by date or by use", () => {
  const now = new Date("2026-12-26T12:00:00Z");
  const link = { expiresAt: "2026-12-26T12:40:00Z", maxUses: 2, useCount: 1 };
  assert.equal(whyEnded(link, now), null);
  assert.equal(formatTimeLeft(link.expiresAt, now), "for 40 more minutes");
  assert.equal(whyEnded({ ...link, useCount: 2 }, now), "Used up");
  assert.equal(whyEnded(link, new Date("2026-12-26T12:40:00Z")), "Expired");
});
