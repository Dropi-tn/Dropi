import { config } from "zod";

// The generated api-zod schemas validate forms in the browser (ADR 0013). On its first parse,
// zod probes `new Function` to decide whether to compile parsers; the CSP forbids eval
// (firebase.json), so the probe throws, is caught, and is still reported as a
// `securitypolicyviolation` (the sign-in check fails on it). Jitless mode skips the probe;
// form-sized payloads lose nothing. Imported before the schemas by every module using them.
config({ jitless: true });
