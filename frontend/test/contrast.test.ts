import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

/** The colours of one theme, such as { ink: "#161c2d" } */
function coloursOf(selector: string): Record<string, string> {
  const block = css.slice(css.indexOf(`\n${selector} {`)).split("}")[0];
  return Object.fromEntries([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(([, name, value]) => [name, value]));
}

/** Relative luminance, as WCAG defines it */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const PAGES = ["bg", "surface", "sunken", "selected"];
const TEXT: [string, string[]][] = [
  ["ink", [...PAGES, "warn-soft"]],
  ["ink-2", PAGES],
  ["ink-3", PAGES],
  ["accent", PAGES],
  ["accent-hover", PAGES],
  ["ok", [...PAGES, "ok-soft"]],
  ["warn", [...PAGES, "warn-soft"]],
  ["bad", [...PAGES, "bad-soft"]],
  ["on-accent", ["accent", "accent-hover"]],
  ["on-bad", ["bad"]],
  ["bg", ["ink", "ink-2"]],
];

for (const [theme, selector] of [["light", ":root"], ["dark", ".dark"]]) {
  const colours = coloursOf(selector);
  const tooWeak = (pairs: [string, string[]][], needed: number) =>
    pairs.flatMap(([front, backs]) =>
      backs
        .map((back) => ({ pair: `${front} on ${back}`, ratio: contrast(colours[front], colours[back]) }))
        .filter(({ ratio }) => !(ratio >= needed))
        .map(({ pair, ratio }) => `${pair}: ${ratio.toFixed(2)}`),
    );

  test(`text is easy to read in the ${theme} theme`, () => assert.deepEqual(tooWeak(TEXT, 4.5), []));
  // The borders of fields and buttons, and the ring around what has the focus
  test(`controls can be told from the page in the ${theme} theme`, () =>
    assert.deepEqual(tooWeak([["edge", ["bg", "surface"]], ["accent", PAGES]], 3), []));
}
