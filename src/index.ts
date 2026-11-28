import { app } from "./api";
import { cleanup } from "./db";
import type { KdsEnv } from "./env";

export default {
	fetch: app.fetch,
	async scheduled(_controller, env): Promise<void> {
		await cleanup(env.DB, Date.now());
	},
} satisfies ExportedHandler<KdsEnv>;
