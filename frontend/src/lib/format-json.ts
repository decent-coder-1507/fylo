/**
 * Puts minified JSON on several lines. It only moves whitespace and never reads the values, because
 * JSON.parse would round large numbers and drop repeated keys. Works for JSON that is cut off, too.
 */
export function formatJson(text: string): string {
  if (text.trim().includes("\n")) return text; // Someone already chose a layout
  let result = "";
  let depth = 0;
  const newLine = () => `\n${"  ".repeat(Math.max(0, depth))}`;

  // Strings are kept whole, including an unfinished one at the end
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"?|\[\s*\]|\{\s*\}|[{}[\],:]|[^\s"{}[\],:]+/g)) {
    if (token === "{" || token === "[") {
      depth++;
      result += token + newLine();
    } else if (token === "}" || token === "]") {
      depth--;
      result += newLine() + token;
    } else if (token === ",") {
      result += token + newLine();
    } else {
      result += token === ":" ? ": " : token;
    }
  }
  return result;
}
