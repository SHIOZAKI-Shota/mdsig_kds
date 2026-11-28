// --- responses

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store", ...headers },
	});
}

export const fail = (status: number, error: string) => json({ error }, status);

export class HttpError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

const MAX_BODY = 16 * 1024;

export async function readJson(request: Request): Promise<Record<string, unknown>> {
	if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) throw new HttpError(415, "the body must be application/json");
	const text = await request.text();
	if (text.length > MAX_BODY) throw new HttpError(413, "the body is too large");
	let v: unknown;
	try {
		v = JSON.parse(text);
	} catch {
		throw new HttpError(400, "the body is not valid JSON");
	}
	if (v === null || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, "the body must be a JSON object");
	return v as Record<string, unknown>;
}
