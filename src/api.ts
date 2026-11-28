import { checkSignerId, decodeKeyValue, keyFingerprint, validateLine, verifyRegistration, verifyRemoval, type RegistrationRequest, type RemovalRequest } from "@mdsig/core";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HttpError, fail, json, readJson } from "./http.ts";
import { confirmationMail, emailSender } from "./mail.ts";
import {
	MAILS_PER_DAY,
	MAILS_PER_HOUR,
	MAX_KEYS,
	addKey,
	consumeChallenge,
	countKeys,
	createChallenge,
	createPending,
	dropPending,
	findPending,
	hashHex,
	listKeys,
	mailsSent,
	removeKeys,
	usePending,
	type PendingRow,
} from "./db.ts";

// --- the key directory API (SPEC 4.7 lookup; registration and removal as used by @mdsig/core and the mdsig CLI)

const KEY_TYPES = new Set(["ed25519", "es256"]);

const str = (v: unknown, name: string, max: number): string => {
	if (typeof v !== "string" || v.length === 0 || v.length > max) throw new HttpError(400, `${name} is missing or too long`);
	return v;
};

function emailOf(v: unknown): string {
	const email = str(v, "email", 254);
	// SPEC 3.4: directory signers are canonical lower-case addresses; clients canonicalize before sending
	const e = checkSignerId("directory", email);
	if (e) throw new HttpError(400, e);
	return email;
}

async function limitIp(request: Request, env: CloudflareBindings): Promise<void> {
	const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
	if (!(await env.RATE_LIMIT.limit({ key: `ip:${ip}` })).success) throw new HttpError(429, "too many requests; try again later");
}

async function limitMail(env: CloudflareBindings, emailHash: string, now: number): Promise<void> {
	if ((await mailsSent(env.DB, emailHash, now - 3600_000)) >= MAILS_PER_HOUR || (await mailsSent(env.DB, emailHash, now - 86400_000)) >= MAILS_PER_DAY) {
		throw new HttpError(429, "too many confirmation emails for this address; try again later");
	}
}

async function sendConfirmation(env: CloudflareBindings, p: Omit<PendingRow, "expires">, now: number): Promise<void> {
	const token = await createPending(env.DB, p, now);
	const mail = await confirmationMail({ action: p.action, email: p.email, type: p.type, key: p.key, link: `${env.BASE_URL.replace(/\/+$/, "")}/confirm#${token}` });
	try {
		await emailSender(env)({ to: p.email, ...mail });
	} catch {
		await dropPending(env.DB, token);
		throw new HttpError(502, "the confirmation email could not be sent");
	}
}

async function lookup(env: CloudflareBindings, emailHash: string): Promise<Response> {
	const found = await listKeys(env.DB, emailHash);
	if (!found) return fail(404, "no confirmed key for this address");
	return json({ email: found.email, verified: "email", keys: found.keys }, 200, { "cache-control": "public, max-age=60" });
}

async function register(request: Request, env: CloudflareBindings, now: number): Promise<Response> {
	await limitIp(request, env);
	const b = await readJson(request);
	const email = emailOf(b.email);
	const type = str(b.type, "type", 16);
	if (!KEY_TYPES.has(type)) throw new HttpError(400, "type must be ed25519 or es256");
	const key = str(b.key, "key", 256);
	if (!decodeKeyValue(`${type}:${key}`)) throw new HttpError(400, `key is not a valid ${type} public key`);
	let label: string | null = null;
	if (b.label !== undefined && b.label !== "") {
		label = str(b.label, "label", 64);
		const e = validateLine(label);
		if (e) throw new HttpError(400, `label: ${e}`);
	}
	const challenge = str(b.challenge, "challenge", 128);
	if (b.proof === null || typeof b.proof !== "object" || Array.isArray(b.proof)) throw new HttpError(400, "proof is missing");
	if (!(await consumeChallenge(env.DB, challenge, now))) throw new HttpError(400, "unknown or expired challenge; request a new one");
	const req = { email, type, key, challenge, proof: b.proof } as RegistrationRequest;
	if (!(await verifyRegistration(req))) throw new HttpError(400, "the proof does not verify for this challenge, address, and key");
	const emailHash = await hashHex(email);
	if ((await countKeys(env.DB, emailHash)) >= MAX_KEYS) throw new HttpError(409, `this address already has ${MAX_KEYS} keys; remove one first`);
	await limitMail(env, emailHash, now);
	await sendConfirmation(env, { action: "register", email, email_hash: emailHash, type, key, label }, now);
	return json({ status: "pending" }, 202);
}

async function removal(request: Request, env: CloudflareBindings, now: number): Promise<Response> {
	await limitIp(request, env);
	const b = await readJson(request);
	const email = emailOf(b.email);
	const key = b.key === undefined || b.key === "" ? null : str(b.key, "key", 256).replace(/^(?:ed25519|es256):/, "");
	const emailHash = await hashHex(email);
	if (b.proof !== undefined) return removeWithProof(env, b, email, emailHash, key, now);
	const found = await listKeys(env.DB, emailHash);
	const target = found?.keys.find((k) => key === null || k.key === key);
	// security: the answer is the same whether or not the address has keys, so the API cannot be used to probe addresses
	if (found && target) {
		await limitMail(env, emailHash, now);
		await sendConfirmation(env, { action: "remove", email, email_hash: emailHash, type: key ? target.type : null, key, label: null }, now);
	}
	return json({ status: "pending" }, 202);
}

// the key that signed the proof removes itself at once; losing a stolen key this way only stops that key from working
async function removeWithProof(env: CloudflareBindings, b: Record<string, unknown>, email: string, emailHash: string, key: string | null, now: number): Promise<Response> {
	const challenge = str(b.challenge, "challenge", 128);
	if (b.proof === null || typeof b.proof !== "object" || Array.isArray(b.proof)) throw new HttpError(400, "proof is missing");
	if (!(await consumeChallenge(env.DB, challenge, now))) throw new HttpError(400, "unknown or expired challenge; request a new one");
	const r = { email, challenge, proof: b.proof } as RemovalRequest;
	const candidates = ((await listKeys(env.DB, emailHash))?.keys ?? []).filter((k) => key === null || k.key === key);
	for (const k of candidates) {
		if (!(await verifyRemoval(r, k))) continue;
		await removeKeys(env.DB, emailHash, k.key);
		return json({ status: "removed", email, type: k.type, fingerprint: await keyFingerprint(`${k.type}:${k.key}`) });
	}
	throw new HttpError(400, "the proof does not match a key registered for this address");
}

async function describe(p: PendingRow) {
	return { action: p.action, email: p.email, type: p.type, fingerprint: p.type && p.key ? await keyFingerprint(`${p.type}:${p.key}`) : null };
}

async function preview(request: Request, env: CloudflareBindings, now: number): Promise<Response> {
	const b = await readJson(request);
	const p = await findPending(env.DB, str(b.token, "token", 128), now);
	if (!p) return fail(404, "the link is invalid, already used, or expired");
	return json(await describe(p));
}

async function confirm(request: Request, env: CloudflareBindings, now: number): Promise<Response> {
	await limitIp(request, env);
	const b = await readJson(request);
	const p = await usePending(env.DB, str(b.token, "token", 128), now);
	if (!p) return fail(404, "the link is invalid, already used, or expired");
	if (p.action === "register") {
		if ((await countKeys(env.DB, p.email_hash)) >= MAX_KEYS) return fail(409, `this address already has ${MAX_KEYS} keys; remove one first`);
		await addKey(env.DB, p, now);
		return json({ status: "registered", ...(await describe(p)) });
	}
	await removeKeys(env.DB, p.email_hash, p.key);
	return json({ status: "removed", ...(await describe(p)) });
}

// SPEC 4.7 requirement 4: browser verifiers fetch keys cross-origin; the API uses no cookies, so every origin may call it
export const app = new Hono<{ Bindings: CloudflareBindings }>();

app.use("/v1/*", cors({ origin: "*", allowMethods: ["GET", "POST", "OPTIONS"], allowHeaders: ["content-type"], maxAge: 86400 }));

app.get("/v1/keys/:hash{[0-9a-f]{64}}", (c) => lookup(c.env, c.req.param("hash")));
app.post("/v1/challenges", async (c) => {
	await limitIp(c.req.raw, c.env);
	return json({ challenge: await createChallenge(c.env.DB, Date.now()) });
});
app.post("/v1/registrations", (c) => register(c.req.raw, c.env, Date.now()));
app.post("/v1/removals", (c) => removal(c.req.raw, c.env, Date.now()));
app.post("/v1/confirm/preview", (c) => preview(c.req.raw, c.env, Date.now()));
app.post("/v1/confirm", (c) => confirm(c.req.raw, c.env, Date.now()));
app.all("/v1/keys/:hash{[0-9a-f]{64}}", () => fail(405, "use GET"));
for (const path of ["/v1/challenges", "/v1/registrations", "/v1/removals", "/v1/confirm/preview", "/v1/confirm"]) app.all(path, () => fail(405, "use POST"));

app.notFound(() => fail(404, "unknown endpoint"));
app.onError((e) => {
	if (e instanceof HttpError) return fail(e.status, e.message);
	console.error(e);
	return fail(500, "internal error");
});
