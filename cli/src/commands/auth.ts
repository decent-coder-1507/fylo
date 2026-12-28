import { Command } from "commander";
import { api } from "../api/api-client.js";
import { getConfig, setConfig } from "../config/config.js";
import { logger } from "../utils/logger.js";
import { askSecret } from "../utils/prompt.js";

const describe = (authenticated: boolean) => (authenticated ? "connected" : "not connected yet. Sign in to Telegram in the web app");

export function registerAuthCommands(program: Command): void {
    program
        .command("login [token]")
        .description("Check an access token and save it. Without a token this asks for it, or reads it from the input")
        .action(async (given: string | undefined) => {
            const token = given?.trim() || await askSecret("Access token (it will not be shown): ");
            if (!token) throw new Error("No access token was given");
            const status = await api.checkStatus(token);
            setConfig({ token });
            logger.output(status, ({ authenticated }) => {
                console.log(`✔ The access token works and was saved. Telegram is ${describe(authenticated)}.`);
            });
        });

    program
        .command("logout")
        .description("Forget the saved access token")
        .action(() => {
            setConfig({ token: null });
            logger.output({ cleared: true }, () => console.log("✔ The access token was removed from this computer."));
        });

    program
        .command("whoami")
        .description("Show which server this uses, and whether it is connected to Telegram")
        .action(async () => {
            const { apiUrl } = getConfig();
            logger.output({ apiUrl, ...await api.checkStatus() }, ({ authenticated }) => {
                console.log(`Server:   ${apiUrl}`);
                console.log(`Telegram: ${describe(authenticated)}`);
            });
        });
}
