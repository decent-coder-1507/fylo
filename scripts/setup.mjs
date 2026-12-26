// Installs and builds everything, and creates backend/.env the first time. Safe to run again after an update.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function run(folder, command) {
    console.log(`\n> ${folder}: ${command}`);
    const { status } = spawnSync(command, { cwd: path.join(root, folder), stdio: "inherit", shell: true });
    if (status !== 0) {
        console.error(`\nSetup stopped because "${command}" failed in ${folder}.`);
        process.exit(1);
    }
}

// The same range as "engines" in package.json
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13) || major === 23) {
    console.error(`Fylo needs Node.js 22.13 or newer, or 24 or newer. This is ${process.version}.`);
    process.exit(1);
}

run("backend", "npm ci");
run("backend", "npx prisma generate");
run("frontend", "npm ci");
// The server also serves the web app, so it uses the API at its own address. A frontend/.env.local for development must not change that.
process.env.NEXT_PUBLIC_API_URL = "/api";
run("frontend", "npm run build");
run("cli", "npm ci");

const settings = path.join(root, "backend", ".env");
if (fs.existsSync(settings)) {
    console.log("\nDone. Your settings in backend/.env were left as they are. Start Fylo with: npm start");
} else {
    const token = randomBytes(24).toString("base64url");
    const example = fs.readFileSync(path.join(root, "backend", ".env.example"), "utf8");
    fs.writeFileSync(settings, example.replace(/^FYLO_ACCESS_TOKEN=.*$/m, () => `FYLO_ACCESS_TOKEN=${token}`), { mode: 0o600 });
    console.log(`
Done. Your settings are in backend/.env, with a new access token. Before you start:
  1. Get API_ID and API_HASH from https://my.telegram.org ("API development tools") and add them.
  2. Set DATABASE_URL to an empty PostgreSQL database.
Then run "npm start", open http://localhost:5000 and unlock it with FYLO_ACCESS_TOKEN.`);
}
