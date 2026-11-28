import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
	createRegistration,
	createSoftwareAuthenticator,
	directoryKeyUrl,
	fromHex,
	parseDirectoryResponse,
	registerWithDirectory,
	requestDirectoryChallenge,
	requestDirectoryRemoval,
	removeWithKey,
	createRemoval,
	sha256,
	signerFromSeed,
	toBase64,
	toHex,
	utf8,
} from "@mdsig/core";
import worker from "../src/index";
import type { KdsEnv } from "../src/env";

const BASE = "https://keys.mdsig.dev";

interface Mail {
	to: string;
	subject: string;
	text: string;
	html: string;
}

function harness(over: Record<string, unknown> = {}) {
	const outbox: Mail[] = [];
	const e = {
		...env,
		EMAIL: {
			send: async (m: Mail) => {
				outbox.push(m);
				return { messageId: "test" };
			},
		},
		RATE_LIMIT: { limit: async () => ({ success: true }) },
		...over,
	} as unknown as KdsEnv;
	const f = ((input: RequestInfo | URL, init?: RequestInit) => worker.fetch!(new Request(input, init) as Request<unknown, IncomingRequestCfProperties>, e)) as typeof fetch;
	return { e, outbox, fetch: f };
}

const post = (f: typeof fetch, path: string, body: unknown) => f(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const tokenOf = (m: Mail) => /\/confirm#([A-Za-z0-9_-]+)/.exec(m.text)![1]!;
let n = 0;
const fresh = () => `user${++n}-${Date.now()}@example.com`;
const seed = async (label: string) => sha256(utf8(`mdsig-directory test ${label}`));
const ed = async (label: string) => signerFromSeed(await seed(label));

async function lookup(f: typeof fetch, email: string) {
	const res = await f(await directoryKeyUrl(BASE, email));
	return { res, body: res.status === 200 ? parseDirectoryResponse(new Uint8Array(await res.arrayBuffer()), email) : null };
}

describe("lookup", () => {
	it("answers 404 with CORS for an address without keys", async () => {
		const h = harness();
		const { res } = await lookup(h.fetch, fresh());
		expect(res.status).toBe(404);
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
		expect(await res.json()).toHaveProperty("error");
	});

	it("rejects malformed paths and methods", async () => {
		const h = harness();
		expect((await h.fetch(`${BASE}/v1/keys/ABC`)).status).toBe(404);
		expect((await post(h.fetch, `/v1/keys/${"0".repeat(64)}`, {})).status).toBe(405);
		expect((await h.fetch(`${BASE}/v1/challenges`)).status).toBe(405);
		expect((await h.fetch(`${BASE}/elsewhere`)).status).toBe(404);
	});

	it("sends CORS headers on errors too, so pages can read the message", async () => {
		const h = harness();
		const bad = await post(h.fetch, "/v1/registrations", { email: "Not Canonical" });
		expect(bad.status).toBe(400);
		expect(bad.headers.get("access-control-allow-origin")).toBe("*");
		const unknown = await h.fetch(`${BASE}/v1/nothing`);
		expect(unknown.status).toBe(404);
		expect(unknown.headers.get("access-control-allow-origin")).toBe("*");
		const wrong = await h.fetch(`${BASE}/v1/confirm`);
		expect(wrong.status).toBe(405);
		expect(wrong.headers.get("access-control-allow-origin")).toBe("*");
	});

	it("answers the CORS preflight", async () => {
		const res = await harness().fetch(`${BASE}/v1/registrations`, { method: "OPTIONS" });
		expect(res.status).toBe(204);
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
		expect(res.headers.get("access-control-allow-headers")).toContain("content-type");
	});
});

describe("registration", () => {
	it("publishes an Ed25519 key after the emailed link is confirmed", async () => {
		const h = harness();
		const email = fresh();
		const signer = await ed("alice");
		await registerWithDirectory(BASE, email, signer, { label: "SECRET-LABEL", fetch: h.fetch });
		expect(h.outbox).toHaveLength(1);
		const mail = h.outbox[0]!;
		expect(mail.to).toBe(email);
		expect(mail.text).toContain("ed25519");
		expect(mail.text + mail.html).not.toContain("SECRET-LABEL");
		expect((await lookup(h.fetch, email)).res.status).toBe(404);
		const token = tokenOf(mail);
		const preview = await post(h.fetch, "/v1/confirm/preview", { token });
		expect(await preview.json()).toMatchObject({ action: "register", email, type: "ed25519" });
		const done = await post(h.fetch, "/v1/confirm", { token });
		expect(await done.json()).toMatchObject({ status: "registered", email });
		const { res, body } = await lookup(h.fetch, email);
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
		expect(body?.verified).toBe("email");
		expect(body?.keys.map((k) => [k.type, toHex(k.key)])).toEqual([["ed25519", toHex(signer.publicKey)]]);
		expect(body?.keys[0]?.added).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
		expect(JSON.stringify(await (await h.fetch(await directoryKeyUrl(BASE, email))).json())).not.toContain("SECRET-LABEL");
	});

	it("publishes a passkey (ES256) proven with a WebAuthn assertion", async () => {
		const h = harness();
		const email = fresh();
		const signer = await createSoftwareAuthenticator("mdsig.dev");
		await registerWithDirectory(BASE, email, signer, { fetch: h.fetch });
		await post(h.fetch, "/v1/confirm", { token: tokenOf(h.outbox[0]!) });
		const { body } = await lookup(h.fetch, email);
		expect(body?.keys.map((k) => k.type)).toEqual(["es256"]);
		expect(toBase64(body!.keys[0]!.key)).toBe(toBase64(signer.publicKey));
	});

	it("spends a challenge once and refuses expired ones", async () => {
		const h = harness();
		const email = fresh();
		const signer = await ed("bob");
		const challenge = await requestDirectoryChallenge(BASE, h.fetch);
		const r = await createRegistration(challenge, email, signer);
		expect((await post(h.fetch, "/v1/registrations", r)).status).toBe(202);
		const again = await post(h.fetch, "/v1/registrations", r);
		expect(again.status).toBe(400);
		expect((await again.json()) as { error: string }).toMatchObject({ error: expect.stringContaining("challenge") });
		const old = await requestDirectoryChallenge(BASE, h.fetch);
		await env.DB.prepare("UPDATE challenges SET expires = 0 WHERE challenge = ?").bind(old).run();
		expect((await post(h.fetch, "/v1/registrations", await createRegistration(old, fresh(), signer))).status).toBe(400);
	});

	it("refuses a proof that does not match the request", async () => {
		const h = harness();
		const signer = await ed("carol");
		const r = await createRegistration(await requestDirectoryChallenge(BASE, h.fetch), fresh(), signer);
		expect((await post(h.fetch, "/v1/registrations", { ...r, email: fresh() })).status).toBe(400);
		const r2 = await createRegistration(await requestDirectoryChallenge(BASE, h.fetch), fresh(), signer);
		const other = await ed("dave");
		expect((await post(h.fetch, "/v1/registrations", { ...r2, key: toBase64(other.publicKey) })).status).toBe(400);
		expect(h.outbox).toHaveLength(0);
	});

	it("refuses addresses that are not canonical and keys that do not decode", async () => {
		const h = harness();
		const signer = await ed("erin");
		const r = await createRegistration(await requestDirectoryChallenge(BASE, h.fetch), "Erin@Example.com", signer);
		expect((await post(h.fetch, "/v1/registrations", r)).status).toBe(400);
		const r2 = await createRegistration(await requestDirectoryChallenge(BASE, h.fetch), fresh(), signer);
		expect((await post(h.fetch, "/v1/registrations", { ...r2, key: "AAAA" })).status).toBe(400);
		expect((await h.fetch(`${BASE}/v1/registrations`, { method: "POST", body: "{}" })).status).toBe(415);
	});

	it("caps keys per address", async () => {
		const h = harness();
		const email = fresh();
		const hash = toHex(await sha256(utf8(email)));
		for (let i = 0; i < 10; i++) await env.DB.prepare("INSERT INTO keys (email_hash, email, type, key, added) VALUES (?, ?, 'ed25519', ?, '2026-01-01T00:00:00Z')").bind(hash, email, `k${i}`).run();
		const r = await createRegistration(await requestDirectoryChallenge(BASE, h.fetch), email, await ed("frank"));
		expect((await post(h.fetch, "/v1/registrations", r)).status).toBe(409);
	});

	it("limits confirmation emails per address and requests per IP", async () => {
		const h = harness();
		const email = fresh();
		for (let i = 0; i < 5; i++) await registerWithDirectory(BASE, email, await ed(`grace${i}`), { fetch: h.fetch });
		await expect(registerWithDirectory(BASE, email, await ed("grace5"), { fetch: h.fetch })).rejects.toThrow(/too many confirmation emails/);
		const blocked = harness({ RATE_LIMIT: { limit: async () => ({ success: false }) } });
		expect((await post(blocked.fetch, "/v1/challenges", {})).status).toBe(429);
	});

	it("drops the request when the email cannot be sent", async () => {
		const h = harness({ EMAIL: { send: async () => { throw new Error("E_DELIVERY_FAILED"); } } });
		const email = fresh();
		await expect(registerWithDirectory(BASE, email, await ed("heidi"), { fetch: h.fetch })).rejects.toThrow(/could not be sent/);
		const rows = await env.DB.prepare("SELECT count(*) AS n FROM pending WHERE email = ?").bind(email).first<number>("n");
		expect(rows).toBe(0);
	});
});

describe("confirmation tokens", () => {
	it("work once and expire", async () => {
		const h = harness();
		await registerWithDirectory(BASE, fresh(), await ed("ivan"), { fetch: h.fetch });
		const token = tokenOf(h.outbox[0]!);
		expect((await post(h.fetch, "/v1/confirm", { token })).status).toBe(200);
		expect((await post(h.fetch, "/v1/confirm", { token })).status).toBe(404);
		await registerWithDirectory(BASE, fresh(), await ed("judy"), { fetch: h.fetch });
		await env.DB.prepare("UPDATE pending SET expires = 0 WHERE used = 0").run();
		expect((await post(h.fetch, "/v1/confirm", { token: tokenOf(h.outbox[1]!) })).status).toBe(404);
		expect((await post(h.fetch, "/v1/confirm", { token: "nope" })).status).toBe(404);
	});
});

describe("removal", () => {
	async function registered(h: ReturnType<typeof harness>, email: string, label: string) {
		const signer = await ed(label);
		await registerWithDirectory(BASE, email, signer, { fetch: h.fetch });
		await post(h.fetch, "/v1/confirm", { token: tokenOf(h.outbox.at(-1)!) });
		return toBase64(signer.publicKey);
	}

	it("answers the same for unknown addresses and sends no mail", async () => {
		const h = harness();
		await requestDirectoryRemoval(BASE, fresh(), { fetch: h.fetch });
		expect(h.outbox).toHaveLength(0);
	});

	it("removes one key or every key after confirmation", async () => {
		const h = harness();
		const email = fresh();
		const k1 = await registered(h, email, "mallory1");
		const k2 = await registered(h, email, "mallory2");
		await requestDirectoryRemoval(BASE, email, { key: `ed25519:${k1}`, fetch: h.fetch });
		expect(h.outbox.at(-1)!.text).toContain("ed25519");
		await post(h.fetch, "/v1/confirm", { token: tokenOf(h.outbox.at(-1)!) });
		expect((await lookup(h.fetch, email)).body?.keys.map((k) => toBase64(k.key))).toEqual([k2]);
		await requestDirectoryRemoval(BASE, email, { fetch: h.fetch });
		const done = await post(h.fetch, "/v1/confirm", { token: tokenOf(h.outbox.at(-1)!) });
		expect(await done.json()).toMatchObject({ status: "removed" });
		expect((await lookup(h.fetch, email)).res.status).toBe(404);
	});
});

describe("removal with the key itself", () => {
	async function confirmed(h: ReturnType<typeof harness>, email: string, signer: Parameters<typeof registerWithDirectory>[2]) {
		await registerWithDirectory(BASE, email, signer, { fetch: h.fetch });
		await post(h.fetch, "/v1/confirm", { token: tokenOf(h.outbox.at(-1)!) });
	}

	it("removes only the Ed25519 key that signs, without email", async () => {
		const h = harness();
		const email = fresh();
		const a = await ed("oscar-a");
		const b = await ed("oscar-b");
		await confirmed(h, email, a);
		await confirmed(h, email, b);
		const mails = h.outbox.length;
		expect(await removeWithKey(BASE, email, a, { fetch: h.fetch })).toMatchObject({ status: "removed", type: "ed25519" });
		expect(h.outbox).toHaveLength(mails);
		expect((await lookup(h.fetch, email)).body?.keys.map((k) => toBase64(k.key))).toEqual([toBase64(b.publicKey)]);
	});

	it("lets a passkey remove itself even when its public key is not known to the client", async () => {
		const h = harness();
		const email = fresh();
		const pk = await createSoftwareAuthenticator("mdsig.dev");
		await confirmed(h, email, pk);
		await confirmed(h, email, await ed("peggy"));
		const anonymous = { alg: pk.alg, rpId: pk.rpId, getAssertion: pk.getAssertion };
		expect(await removeWithKey(BASE, email, anonymous, { fetch: h.fetch })).toMatchObject({ status: "removed", type: "es256" });
		expect((await lookup(h.fetch, email)).body?.keys.map((k) => k.type)).toEqual(["ed25519"]);
	});

	it("refuses proofs for another address, reused challenges, registration proofs, and unregistered keys", async () => {
		const h = harness();
		const email = fresh();
		const signer = await ed("trent");
		await confirmed(h, email, signer);
		const forOther = await createRemoval(await requestDirectoryChallenge(BASE, h.fetch), fresh(), signer);
		expect((await post(h.fetch, "/v1/removals", { ...forOther, email })).status).toBe(400);
		const r = await createRemoval(await requestDirectoryChallenge(BASE, h.fetch), email, await ed("stranger"));
		expect((await post(h.fetch, "/v1/removals", r)).status).toBe(400);
		const reg = await createRegistration(await requestDirectoryChallenge(BASE, h.fetch), email, signer);
		expect((await post(h.fetch, "/v1/removals", { email, challenge: reg.challenge, proof: reg.proof })).status).toBe(400);
		const good = await createRemoval(await requestDirectoryChallenge(BASE, h.fetch), email, signer);
		expect((await post(h.fetch, "/v1/removals", good)).status).toBe(200);
		expect((await post(h.fetch, "/v1/removals", good)).status).toBe(400);
		expect((await lookup(h.fetch, email)).res.status).toBe(404);
	});
});

describe("cleanup", () => {
	it("deletes expired challenges and requests", async () => {
		const h = harness();
		await env.DB.prepare("INSERT INTO challenges (challenge, expires) VALUES ('expired-c', 1)").run();
		await env.DB.prepare("INSERT INTO pending (token_hash, action, email, email_hash, created, expires) VALUES ('expired-p', 'remove', 'x@example.com', ?, 0, 1)").bind(toHex(fromHex("00"))).run();
		await worker.scheduled!({ cron: "17 18 * * *", scheduledTime: Date.now(), noRetry() {} } as ScheduledController, h.e);
		expect(await env.DB.prepare("SELECT count(*) AS n FROM challenges WHERE challenge = 'expired-c'").first<number>("n")).toBe(0);
		expect(await env.DB.prepare("SELECT count(*) AS n FROM pending WHERE token_hash = 'expired-p'").first<number>("n")).toBe(0);
	});
});
