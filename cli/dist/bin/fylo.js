#!/usr/bin/env node
import fs from "fs";
import { Command, CommanderError } from "commander";
import { registerAuthCommands } from "../commands/auth.js";
import { registerConfigCommands } from "../commands/config.js";
import { registerDoctorCommand } from "../commands/doctor.js";
import { registerFileCommands } from "../commands/files.js";
import { registerRestoreCommands } from "../commands/restore.js";
import { registerShareCommands } from "../commands/share.js";
import { registerSyncCommands } from "../commands/sync.js";
import { registerTrashCommands } from "../commands/trash.js";
import { registerUploadCommands } from "../commands/upload.js";
import { registerIndexCommands } from "../commands/vault-index.js";
import { logger } from "../utils/logger.js";
// Windows looks for programs in the current folder first. Never run a "git" that a downloaded folder brings along.
process.env.NoDefaultCurrentDirectoryInExePath = "1";
const { version } = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
// "--version" can't be an option of the program, because "upload" and "sync" have one for the version of a build
if (process.argv[2] === "--version")
    process.argv[2] = "--version-cli";
const program = new Command();
program
    .name("fylo")
    .description("Store builds and project files in your own Fylo vault, and get them back")
    .version(version, "-v, --version-cli", "Show the version of this command line. \"fylo --version\" works too")
    .option("--json", "Write the result to stdout as JSON")
    .option("--verbose", "Show where errors come from")
    .option("--no-color", "Do not use colors")
    // Report problems through exceptions, and let the process end by itself
    .exitOverride();
program.hook("preAction", () => logger.init(program.opts()));
registerAuthCommands(program);
registerSyncCommands(program);
registerUploadCommands(program);
registerFileCommands(program);
registerTrashCommands(program);
registerRestoreCommands(program);
registerShareCommands(program);
registerDoctorCommand(program);
registerIndexCommands(program);
registerConfigCommands(program);
try {
    await program.parseAsync(process.argv);
}
catch (error) {
    // Commander has already explained what was wrong with the command
    if (error instanceof CommanderError)
        process.exitCode = error.exitCode;
    else
        logger.fail(error);
}
