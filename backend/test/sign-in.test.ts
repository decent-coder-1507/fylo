import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { install } from "./fakes.ts";

const client = (await install()).client as any;
const auth = await import("../src/modules/auth/auth.service.ts");

const refusal = (code: number, errorMessage: string) => Object.assign(new Error(errorMessage), { code, errorMessage });
let signedIn = false;
let requests: string[] = [];
client.isUserAuthorized = async () => signedIn;
client.checkAuthorization = async () => signedIn;
const answers = { sendCode: () => {}, code: (_: string) => {}, password: async (_: string) => {} };

client.sendCode = async (_: any, phone: string) => {
    requests.push(`sendCode ${phone}`);
    answers.sendCode();
    return { phoneCodeHash: "hash", isCodeViaApp: true };
};
client.invoke = async (request: any) => {
    requests.push(request.className);
    if (request.className === "auth.SignIn") {
        answers.code(request.phoneCode);
        signedIn = true;
        return { user: {} };
    }
};
afterEach(() => { signedIn = false; requests = []; answers.sendCode = () => {}; answers.code = () => {}; });

test("a refused phone number is reported once, not sent to Telegram again and again", async () => {
    answers.sendCode = () => { throw refusal(400, "PHONE_NUMBER_INVALID"); };
    const status = await auth.sendCode("+1");
    assert.equal(status.status, "error");
    assert.match(status.error!, /country code/);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(requests.length, 1);
});

test("being asked to wait does not lead to more requests", async () => {
    answers.sendCode = () => { throw Object.assign(refusal(420, "FLOOD"), { seconds: 3600 }); };
    assert.equal((await auth.sendCode("+1")).status, "error");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(requests.length, 1);
});

test("a wrong code can be corrected", async () => {
    assert.equal((await auth.sendCode("+15550100")).status, "waiting_code");
    answers.code = (code) => { if (code !== "12345") throw refusal(400, "PHONE_CODE_INVALID"); };

    const wrong = await auth.submitCode("00000");
    assert.equal(wrong.status, "waiting_code");
    assert.match(wrong.error!, /not right/);

    const right = await auth.submitCode("12345");
    assert.equal(right.authenticated, true);
});

test("asking for a new code replaces the first attempt", async () => {
    await auth.sendCode("+15550100");
    assert.equal((await auth.sendCode("+15550101")).status, "waiting_code");
    assert.equal((await auth.submitCode("12345")).authenticated, true);
    assert.equal(requests.filter((name) => name === "auth.SignIn").length, 1);
});

test("a code nobody asked for is refused", async () => {
    await assert.rejects(auth.submitPassword("secret"), { status: 409 });
});
