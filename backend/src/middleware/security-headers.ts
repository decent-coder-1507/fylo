import { NextFunction, Request, Response } from "express";
import { LocalStorageProvider } from "../modules/storage/local.provider";
import { globalStorageProvider } from "../modules/storage/storage.factory";

/** Previews kept with Cloudinary or R2 are loaded from there. Otherwise everything comes from this server. */
const previewHosts = globalStorageProvider instanceof LocalStorageProvider ? "" : " https:";

const POLICY = Object.entries({
    "default-src": "'self'",
    // Next.js puts small scripts and styles into its pages. The checksum of a large upload is made with WebAssembly.
    "script-src": "'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src": "'self' 'unsafe-inline'",
    "img-src": `'self' data: blob:${previewHosts}`,
    "media-src": "'self' blob:",
    "connect-src": `'self'${previewHosts}`,
    "frame-src": "'self' blob:",
    "object-src": "'none'",
    "base-uri": "'none'",
    "form-action": "'self'",
    "frame-ancestors": "'self'",
}).map(([name, value]) => `${name} ${value}`).join("; ");

/** The access token is in the browser's storage, so no page may load or run anything from elsewhere. */
export function setSecurityHeaders(_req: Request, res: Response, next: NextFunction) {
    res.setHeader("Content-Security-Policy", POLICY);
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Share links are secrets, so other sites must not learn the address someone came from
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
}
