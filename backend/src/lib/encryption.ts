import { createCipheriv, createDecipheriv, randomBytes, scrypt, ScryptOptions } from "crypto";
import { promisify } from "util";
import { HttpError } from "./http-error";

/** Encrypted content is: this mark, the salt (16 bytes), the nonce (12), the authentication tag (16), and the data. */
const MARK = Buffer.from("FYLOENC1");
const HEADER_SIZE = MARK.length + 16 + 12 + 16;
/** What OWASP recommends for scrypt with 32 MB of memory. Changing it needs a new mark. */
const COST: ScryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

const deriveKey = promisify<string, Buffer, number, ScryptOptions, Buffer>(scrypt);

/** Encrypts with a key made from the password (scrypt, AES-256-GCM). */
export async function encrypt(data: Buffer, password: string): Promise<Buffer> {
    const [salt, nonce] = [randomBytes(16), randomBytes(12)];
    const cipher = createCipheriv("aes-256-gcm", await deriveKey(password, salt, 32, COST), nonce);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([MARK, salt, nonce, cipher.getAuthTag(), encrypted]);
}

/** Decrypts what `encrypt` made. Refuses a wrong password, and content that was changed. */
export async function decrypt(content: Buffer, password: string): Promise<Buffer> {
    if (content.length < HEADER_SIZE || !content.subarray(0, MARK.length).equals(MARK)) throw new HttpError(400, "This is not an encrypted Fylo file");
    let position = MARK.length;
    const take = (length: number) => content.subarray(position, position += length);
    const [salt, nonce, tag] = [take(16), take(12), take(16)];

    const decipher = createDecipheriv("aes-256-gcm", await deriveKey(password, salt, 32, COST), nonce);
    decipher.setAuthTag(tag);
    try {
        return Buffer.concat([decipher.update(content.subarray(position)), decipher.final()]);
    } catch {
        throw new HttpError(400, "The password is wrong, or the backup is damaged", "WRONG_PASSWORD");
    }
}
