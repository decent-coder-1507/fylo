const UNITS = ["Bytes", "KB", "MB", "GB", "TB"];

export function formatBytes(bytes: number | null | undefined): string {
    if (!bytes) return "0 Bytes";
    const unit = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${parseFloat((bytes / 1024 ** unit).toFixed(2))} ${UNITS[unit]}`;
}

export const formatTime = (date: string) => new Date(date).toLocaleString();

/** Prints rows as aligned columns. */
export function printTable(headings: string[], rows: (string | number | null | undefined)[][]): void {
    const cells = [headings, ...rows].map((row) => row.map((cell) => String(cell ?? "-")));
    const widths = headings.map((_, column) => Math.max(...cells.map((row) => row[column].length)));
    for (const row of cells) console.log(row.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd());
}
