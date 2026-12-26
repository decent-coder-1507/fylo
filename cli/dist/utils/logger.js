import chalk from "chalk";
const isOn = (value) => value === "1" || value === "true";
/** Progress and problems go to stderr. Only the result of a command goes to stdout, so scripts can read it. */
class Logger {
    isJson = isOn(process.env.FYLO_JSON);
    isVerbose = isOn(process.env.FYLO_VERBOSE);
    isColored = process.env.NO_COLOR === undefined && Boolean(process.stderr.isTTY);
    init(options) {
        this.isJson ||= Boolean(options.json);
        this.isVerbose ||= Boolean(options.verbose);
        this.isColored &&= options.color !== false;
    }
    write(level, message, text, color) {
        const line = this.isJson
            ? JSON.stringify({ timestamp: new Date().toISOString(), level, message })
            : this.isColored ? color(text) : text;
        process.stderr.write(`${line}\n`);
    }
    info(message) {
        this.write("INFO", message, message, (text) => text);
    }
    warn(message) {
        this.write("WARN", message, `Warning: ${message}`, chalk.yellow);
    }
    error(message, error) {
        const full = error ? `${message}: ${error.message ?? error}` : message;
        this.write("ERROR", full, `Error: ${full}`, chalk.red);
        if (this.isVerbose && error?.stack)
            this.write("DEBUG", error.stack, error.stack, chalk.gray);
    }
    /** Writes the result of a command: as JSON, or with the given function for people. */
    output(result, print) {
        if (this.isJson)
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else
            print(result);
    }
    /** Reports that a command failed. The process then ends by itself, because process.exit can crash Node on Windows. */
    fail(error) {
        const message = String(error?.message ?? error);
        this.error(message);
        if (this.isVerbose && error?.stack)
            this.write("DEBUG", error.stack, error.stack, chalk.gray);
        this.output({ error: message }, () => { });
        process.exitCode = 1;
    }
}
export const logger = new Logger();
