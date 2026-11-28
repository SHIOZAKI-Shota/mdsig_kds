import { sha256, toBase64Url, toHex, utf8 } from "@mdsig/core";

// --- storage

export const CHALLENGE_TTL = 10 * 60 * 1000;
export const PENDING_TTL = 24 * 60 * 60 * 1000;
export const MAX_KEYS = 10;
export const MAILS_PER_HOUR = 5;
export const MAILS_PER_DAY = 10;

export interface KeyRow {
	type: string;
	key: string;
	added: string;
}

export interface PendingRow {
	action: "register" | "remove";
	email: string;
	email_hash: string;
	type: string | null;
	key: string | null;
	label: string | null;
	expires: number;
}

export const hashHex = async (s: string) => toHex(await sha256(utf8(s)));
export const randomToken = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

export async function listKeys(db: D1Database, emailHash: string): Promise<{ email: string; keys: KeyRow[] } | null> {
	const { results } = await db.prepare("SELECT email, type, key, added FROM keys WHERE email_hash = ? ORDER BY added, key").bind(emailHash).all<KeyRow & { email: string }>();
	if (!results.length) return null;
	return { email: results[0]!.email, keys: results.map(({ type, key, added }) => ({ type, key, added })) };
}

export async function countKeys(db: D1Database, emailHash: string): Promise<number> {
	return (await db.prepare("SELECT count(*) AS n FROM keys WHERE email_hash = ?").bind(emailHash).first<number>("n")) ?? 0;
}

export async function createChallenge(db: D1Database, now: number): Promise<string> {
	const challenge = randomToken();
	await db.prepare("INSERT INTO challenges (challenge, expires) VALUES (?, ?)").bind(challenge, now + CHALLENGE_TTL).run();
	return challenge;
}

// security: the challenge is spent before the proof is checked, so a failed attempt cannot be retried with it
export async function consumeChallenge(db: D1Database, challenge: string, now: number): Promise<boolean> {
	const row = await db.prepare("DELETE FROM challenges WHERE challenge = ? RETURNING expires").bind(challenge).first<{ expires: number }>();
	return !!row && row.expires > now;
}

export async function mailsSent(db: D1Database, emailHash: string, since: number): Promise<number> {
	return (await db.prepare("SELECT count(*) AS n FROM pending WHERE email_hash = ? AND created > ?").bind(emailHash, since).first<number>("n")) ?? 0;
}

export async function createPending(db: D1Database, p: Omit<PendingRow, "expires">, now: number): Promise<string> {
	const token = randomToken();
	await db
		.prepare("INSERT INTO pending (token_hash, action, email, email_hash, type, key, label, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
		.bind(await hashHex(token), p.action, p.email, p.email_hash, p.type, p.key, p.label, now, now + PENDING_TTL)
		.run();
	return token;
}

export async function dropPending(db: D1Database, token: string): Promise<void> {
	await db.prepare("DELETE FROM pending WHERE token_hash = ?").bind(await hashHex(token)).run();
}

export async function findPending(db: D1Database, token: string, now: number): Promise<PendingRow | null> {
	return db
		.prepare("SELECT action, email, email_hash, type, key, label, expires FROM pending WHERE token_hash = ? AND used = 0 AND expires > ?")
		.bind(await hashHex(token), now)
		.first<PendingRow>();
}

// security: marking the row used in the same statement that reads it makes a token work once even under concurrent requests
export async function usePending(db: D1Database, token: string, now: number): Promise<PendingRow | null> {
	return db
		.prepare("UPDATE pending SET used = 1 WHERE token_hash = ? AND used = 0 AND expires > ? RETURNING action, email, email_hash, type, key, label, expires")
		.bind(await hashHex(token), now)
		.first<PendingRow>();
}

export async function addKey(db: D1Database, p: PendingRow, now: number): Promise<void> {
	await db
		.prepare("INSERT OR IGNORE INTO keys (email_hash, email, type, key, label, added) VALUES (?, ?, ?, ?, ?, ?)")
		.bind(p.email_hash, p.email, p.type, p.key, p.label, new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z"))
		.run();
}

export async function removeKeys(db: D1Database, emailHash: string, key: string | null): Promise<number> {
	const r = key
		? await db.prepare("DELETE FROM keys WHERE email_hash = ? AND key = ?").bind(emailHash, key).run()
		: await db.prepare("DELETE FROM keys WHERE email_hash = ?").bind(emailHash).run();
	return r.meta.changes ?? 0;
}

export async function cleanup(db: D1Database, now: number): Promise<void> {
	await db.batch([db.prepare("DELETE FROM challenges WHERE expires <= ?").bind(now), db.prepare("DELETE FROM pending WHERE expires <= ?").bind(now)]);
}
