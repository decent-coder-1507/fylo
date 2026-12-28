import readline from "readline";
import { Writable } from "stream";

/** Asks on stderr, because stdout carries the result. Returns null if the input ends without an answer. */
function ask(question: string, options: Partial<readline.ReadLineOptions>): Promise<string | null> {
    const prompt = readline.createInterface({ input: process.stdin, output: process.stderr, ...options });
    process.stderr.write(question);
    return new Promise((resolve) => {
        prompt.once("line", (answer) => {
            resolve(answer);
            prompt.close();
        });
        prompt.once("close", () => resolve(null));
    });
}

export async function confirm(question: string): Promise<boolean> {
    return /^y(es)?$/i.test((await ask(`${question} (y/n): `, {}))?.trim() ?? "");
}

/** Reads a line that should not show on the screen. */
export async function askSecret(question: string): Promise<string> {
    const hidden = new Writable({ write: (_chunk, _encoding, done) => done() });
    const isTerminal = Boolean(process.stdin.isTTY);
    const answer = await ask(question, { output: hidden, terminal: isTerminal });
    if (isTerminal) process.stderr.write("\n");
    return answer?.trim() ?? "";
}
