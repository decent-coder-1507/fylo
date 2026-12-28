import chalk from "chalk";

const isOn = (value?: string) => value === "1" || value === "true";

/** Progress and problems go to stderr. Only the result of a command goes to stdout, so scripts can read it. */
class Logger {
    private isJson = isOn(process.env.FYLO_JSON);
    private isVerbose = isOn(process.env.FYLO_VERBOSE);
    private isColored = process.env.NO_COLOR === undefined && Boolean(process.stderr.isTTY);

    public init(options: { json?: boolean; verbose?: boolean; color?: boolean }) {
        this.isJson ||= Boolean(options.json);
        this.isVerbose ||= Boolean(options.verbose);
        this.isColored &&= options.color !== false;
    }

    private write(level: string, message: string, text: string, color: (text: string) => string) {
        const line = this.isJson
            ? JSON.stringify({ timestamp: new Date().toISOString(), level, message })
            : this.isColored ? color(text) : text;
        process.stderr.write(`${line}\n`);
    }

    public info(message: string) {
        this.write("INFO", message, message, (text) => text);
    }

    public warn(message: string) {
        this.write("WARN", message, `Warning: ${message}`, chalk.yellow);
    }

    public error(message: string, error?: any) {
        const full = error ? `${message}: ${error.message ?? error}` : message;
        this.write("ERROR", full, `Error: ${full}`, chalk.red);
        if (this.isVerbose && error?.stack) this.write("DEBUG", error.stack, error.stack, chalk.gray);
    }

    /** Writes the result of a command: as JSON, or with the given function for people. */
    public output<T>(result: T, print: (result: T) => void) {
        if (this.isJson) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else print(result);
    }

    /** Reports that a command failed. The process then ends by itself, because process.exit can crash Node on Windows. */
    public fail(error: any) {
        const message = String(error?.message ?? error);
        this.error(message);
        if (this.isVerbose && error?.stack) this.write("DEBUG", error.stack, error.stack, chalk.gray);
        this.output({ error: message }, () => {});
        process.exitCode = 1;
    }
}

export const logger = new Logger();
