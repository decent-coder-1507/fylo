import { run } from "./run";

// Node ends without an error when nothing is left to wait for, even if run() never finished. Only a finished run is a success.
process.exitCode = 1;

run(process.env).then(
    () => process.exit(0), // The Telegram library can keep a timer running
    (error) => {
        let text = String(error?.message ?? error);
        for (const secret of [process.env["INPUT_BOT-TOKEN"], process.env["INPUT_API-HASH"]]) {
            if (secret?.trim()) text = text.replaceAll(secret.trim(), "***");
        }
        // Line breaks would end the command, and the rest could be read as another one
        console.log(`::error::${text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`);
        process.exit(1);
    },
);
