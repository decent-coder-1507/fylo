import { Command } from "commander";
import { Config, CONFIG_FILE, getConfig, setConfig } from "../config/config.js";
import { logger } from "../utils/logger.js";

const KEYS: (keyof Config)[] = ["apiUrl", "token"];

function requireKey(key: string): keyof Config {
    if (!KEYS.includes(key as keyof Config)) throw new Error(`There is no setting "${key}". Use one of: ${KEYS.join(", ")}`);
    return key as keyof Config;
}

export function registerConfigCommands(program: Command): void {
    const config = program.command("config").description("Show or change the settings of this command line");

    config
        .command("show")
        .description("Show the settings in use, and where they are saved")
        .action(() => {
            const { apiUrl, token } = getConfig();
            logger.output({ file: CONFIG_FILE, apiUrl, hasToken: Boolean(token) }, (settings) => {
                console.log(`File:   ${settings.file}`);
                console.log(`apiUrl: ${settings.apiUrl}`);
                console.log(`token:  ${settings.hasToken ? "set (to see it: fylo config get token)" : "not set"}`);
            });
        });

    config
        .command("set <key> <value>")
        .description("Change a setting, for example: set apiUrl http://localhost:5000/api")
        .action((key: string, value: string) => {
            setConfig({ [requireKey(key)]: value === "null" ? null : value });
            logger.output({ key, saved: true }, () => console.log(`✔ Saved ${key}.`));
        });

    config
        .command("get <key>")
        .description("Show one setting")
        .action((key: string) => {
            const value = getConfig()[requireKey(key)];
            logger.output({ [key]: value }, () => console.log(value));
        });
}
