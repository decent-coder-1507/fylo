import fs from "fs";
import os from "os";
import path from "path";

export interface Config {
    apiUrl: string;
    token: string | null;
}

export const CONFIG_FILE = path.join(os.homedir(), ".fylo", "config.json");

const DEFAULTS: Config = { apiUrl: "http://localhost:5000/api", token: null };

/** The settings on disk, without those from the environment. */
function readSaved(): Config {
    if (!fs.existsSync(CONFIG_FILE)) return DEFAULTS;
    try {
        const { apiUrl, token } = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
        return { apiUrl: apiUrl || DEFAULTS.apiUrl, token: token || null };
    } catch (error: any) {
        throw new Error(`The settings in ${CONFIG_FILE} can't be read. Correct or delete that file (${error.message})`);
    }
}

/** The settings in use. Environment variables come first. */
export function getConfig(): Config {
    const saved = readSaved();
    const token = process.env.FYLO_API_KEY || process.env.FYLO_TOKEN;
    return { apiUrl: process.env.FYLO_API_URL || saved.apiUrl, token: token?.trim() || saved.token };
}

/** Saves settings in a file only this user can read, because the token gives access to every file in the vault. */
export function setConfig(changes: Partial<Config>): void {
    const settings = JSON.stringify({ ...readSaved(), ...changes }, null, 2);
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true, mode: 0o700 });
    fs.rmSync(`${CONFIG_FILE}.new`, { force: true });
    fs.writeFileSync(`${CONFIG_FILE}.new`, settings, { mode: 0o600 });
    fs.renameSync(`${CONFIG_FILE}.new`, CONFIG_FILE);
}
