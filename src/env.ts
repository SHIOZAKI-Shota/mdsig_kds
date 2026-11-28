// --- bindings, as declared in wrangler.jsonc (an embedding Worker declares the same names)

export interface KdsEnv {
	DB: D1Database;
	EMAIL: SendEmail;
	RATE_LIMIT: RateLimit;
	BASE_URL: string;
	MAIL_FROM: string;
}
