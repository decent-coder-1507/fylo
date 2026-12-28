const SAMPLE_CHARS = 8000;
const MAX_CONTROL_SHARE = 0.02;

/**
 * Reads a file as text: UTF-16 when it starts with that marker, as files written by PowerShell do, and UTF-8
 * otherwise. Returns null when the content is not text, whatever the file is called.
 */
export function decodeText(bytes: Uint8Array): string | null {
    const isLittleEndian = bytes[0] === 0xff && bytes[1] === 0xfe;
    const isBigEndian = bytes[0] === 0xfe && bytes[1] === 0xff;
    const text = new TextDecoder(isLittleEndian ? "utf-16le" : isBigEndian ? "utf-16be" : "utf-8").decode(bytes);

    const sample = text.slice(0, SAMPLE_CHARS);
    const controls = sample.match(/[\0-\x08\x0e-\x1a\x1c-\x1f]/g)?.length ?? 0;
    if (controls > sample.length * MAX_CONTROL_SHARE) return null;
    return text.replaceAll("\0", ""); // PostgreSQL can't store these, and logs can contain a few
}
