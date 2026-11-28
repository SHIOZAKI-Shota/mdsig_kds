import { app } from "./api.ts";
import { cleanup } from "./db.ts";

export default {
	fetch: app.fetch,
	async scheduled(_controller, env): Promise<void> {
		await cleanup(env.DB, Date.now());
	},
} satisfies ExportedHandler<CloudflareBindings>;
