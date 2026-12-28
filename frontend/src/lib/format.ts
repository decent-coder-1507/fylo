const UNITS = ["bytes", "KB", "MB", "GB", "TB"];

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "Unknown size";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  if (unit === 0) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  // 1023.96 KB would be shown as "1024 KB"
  if (value >= 1023.5 && unit < UNITS.length - 1) return `1 ${UNITS[unit + 1]}`;
  return `${value < 10 ? Number(value.toFixed(1)) : Math.round(value)} ${UNITS[unit]}`;
}

/** "3 files", "1 file", "5,214 files" */
export const count = (amount: number, one: string, many = `${one}s`): string =>
  `${amount.toLocaleString()} ${amount === 1 ? one : many}`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Short form for lists. The full date belongs in a title next to it. */
export function formatDate(value: string | Date, now = new Date()): string {
  const date = new Date(value);
  const age = now.getTime() - date.getTime();
  if (Number.isNaN(age)) return "Unknown date";
  if (age >= -MINUTE && age < MINUTE) return "just now";
  if (age > 0 && age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (date.toDateString() === now.toDateString()) {
    return `today, ${date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: sameYear ? undefined : "numeric" });
}

export const formatFullDate = (value: string | Date): string =>
  new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** "for 40 more minutes", "until 2 January". Null when the time has passed. */
export function formatTimeLeft(value: string | Date, now = new Date()): string | null {
  const date = new Date(value);
  const left = date.getTime() - now.getTime();
  if (left <= 0) return null;
  if (left < HOUR) return `for ${count(Math.max(1, Math.round(left / MINUTE)), "more minute")}`;
  if (left < DAY) return `for ${count(Math.round(left / HOUR), "more hour")}`;
  const sameYear = date.getFullYear() === now.getFullYear();
  return `until ${date.toLocaleDateString(undefined, { day: "numeric", month: "long", year: sameYear ? undefined : "numeric" })}`;
}

/** `fylo sync` stores the relative path as the file's name: "assets/js/app.js" is app.js in assets/js/. */
export function splitPath(path: string): { directory: string; name: string } {
  const cut = path.lastIndexOf("/") + 1;
  return { directory: path.slice(0, cut), name: path.slice(cut) };
}

/** Splits a name so the middle can be shortened while the end and the extension stay readable. */
export function splitName(name: string): { start: string; end: string } {
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 && name.length - dot <= 10 ? name.length - dot : 0;
  const characters = [...name];
  const keep = Math.min(characters.length, extension + 6);
  return { start: characters.slice(0, -keep).join(""), end: characters.slice(-keep).join("") };
}
