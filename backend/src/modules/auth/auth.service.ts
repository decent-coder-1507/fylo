import { Api } from "telegram";
import { HttpError } from "../../lib/http-error";
import { client, forgetSession, saveSession } from "../../lib/telegram/client";
import { withStallLimit } from "../../lib/telegram/requests";
import { aiLane, backupLane, previewLane, trashLane } from "../jobs/job-lane";

type SignInStatus = "idle" | "waiting_code" | "waiting_password" | "error";

const STATUS_TIMEOUT_MS = 5_000;
const STEP_TIMEOUT_MS = 30_000;

/** Telegram's names for the mistakes people make while signing in. */
const MESSAGES: Record<string, string> = {
    PHONE_NUMBER_INVALID: "This phone number is not valid. Include the country code, for example +49.",
    PHONE_NUMBER_BANNED: "Telegram has banned this phone number.",
    PHONE_CODE_INVALID: "This code is not right. Check it and try again.",
    PHONE_CODE_EXPIRED: "This code has expired. Ask for a new one.",
    PASSWORD_HASH_INVALID: "This password is not right. Try again.",
    API_ID_INVALID: "Telegram does not accept the API_ID and API_HASH in the server's settings.",
};
const describe = (error: any): string => MESSAGES[error?.errorMessage] ?? error?.message ?? String(error);
/** After these, the person can simply enter the code or password again. */
const canTryAgain = (error: any) => ["PHONE_CODE_INVALID", "PASSWORD_HASH_INVALID"].includes(error?.errorMessage);

/** One attempt to sign in. It stops at each question until the person answers in the web app. */
class SignIn {
    public status: SignInStatus = "idle";
    public error?: string;
    private cancelled = false;
    private answer?: { resolve: (value: string) => void; reject: (error: Error) => void };
    private settled!: () => void;
    private step!: Promise<void>;

    constructor(phoneNumber: string) {
        this.beginStep();
        client.start({
            phoneNumber,
            phoneCode: () => this.ask("waiting_code"),
            password: () => this.ask("waiting_password"),
            // GramJS repeats the failed request until this throws
            onError: async (error) => {
                if (!canTryAgain(error)) throw error;
                this.error = describe(error);
                return false;
            },
        }).then(() => {
            saveSession();
            this.finish("idle");
            console.log("✅ Signed in to Telegram");
            for (const lane of [previewLane, aiLane, trashLane, backupLane]) lane.wake();
        }, (error) => {
            if (this.cancelled) return;
            console.error("❌ Signing in to Telegram failed:", describe(error));
            this.finish("error", describe(error));
        });
    }

    /** Passes on what the person entered and waits for Telegram's reaction. */
    public async reply(expected: SignInStatus, value: string): Promise<void> {
        if (this.status !== expected || !this.answer) throw new HttpError(409, "Telegram is not waiting for this. Start signing in again.");
        const { resolve } = this.answer;
        this.error = undefined;
        this.beginStep();
        resolve(value);
        await this.untilNextStep();
    }

    public async untilNextStep(): Promise<void> {
        await Promise.race([this.step, new Promise((resolve) => setTimeout(resolve, STEP_TIMEOUT_MS).unref())]);
    }

    public cancel(): void {
        this.cancelled = true;
        this.answer?.reject(new Error("Signing in was cancelled"));
    }

    private beginStep(): void {
        this.answer = undefined;
        this.step = new Promise((resolve) => { this.settled = resolve; });
    }

    private ask(status: SignInStatus): Promise<string> {
        const answer = new Promise<string>((resolve, reject) => { this.answer = { resolve, reject }; });
        this.finish(status, this.error);
        return answer;
    }

    private finish(status: SignInStatus, error?: string): void {
        this.status = status;
        this.error = error;
        this.settled();
    }
}

let signIn: SignIn | undefined;

export const pendingSignIn = () => signIn && { status: signIn.status, error: signIn.error };

export interface AuthStatus {
    authenticated: boolean;
    status: SignInStatus | "authenticated";
    error?: string;
    user?: { id: string; firstName?: string; lastName?: string; username?: string; phone?: string } | null;
}

export async function getAuthStatus(): Promise<AuthStatus> {
    const pending = { authenticated: false, status: signIn?.status ?? "idle", error: signIn?.error };
    try {
        if (!client.connected) return { ...pending, error: pending.error ?? "Telegram is not connected. The server keeps trying to reach it." };
        if (!(await withStallLimit(() => client.isUserAuthorized(), STATUS_TIMEOUT_MS))) return pending;
    } catch (error) {
        return { ...pending, status: "error", error: describe(error) };
    }

    const me: any = await withStallLimit(() => client.getMe(), STATUS_TIMEOUT_MS).catch(() => null);
    return {
        authenticated: true,
        status: "authenticated",
        user: me && { id: me.id.toString(), firstName: me.firstName, lastName: me.lastName, username: me.username, phone: me.phone },
    };
}

export async function sendCode(phoneNumber: string) {
    if (!client.connected) await client.connect();
    signIn?.cancel();
    signIn = new SignIn(phoneNumber);
    await signIn.untilNextStep();
    return getAuthStatus();
}

export async function submitCode(code: string) {
    if (!signIn) throw new HttpError(409, "Ask for a code first.");
    await signIn.reply("waiting_code", code);
    return getAuthStatus();
}

export async function submitPassword(password: string) {
    if (!signIn) throw new HttpError(409, "Ask for a code first.");
    await signIn.reply("waiting_password", password);
    return getAuthStatus();
}

export async function logout() {
    if (!client.connected) await client.connect();
    signIn?.cancel();
    signIn = undefined;
    await withStallLimit(() => client.invoke(new Api.auth.LogOut())).catch((error: any) => {
        // Already signed out, for example from the list of devices in the Telegram app
        if (error?.code !== 401) throw error;
    });
    forgetSession();
    return { success: true };
}
