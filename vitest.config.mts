import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: { alias: { obsidian: fileURLToPath(new URL("./test/obsidian.ts", import.meta.url)) } },
	test: {
		environment: "node",
		include: ["test/**/*.test.ts"],
		exclude: ["test/e2e/**", ".obsidian-cache/**", "node_modules/**"],
		pool: "forks",
		testTimeout: 30_000,
	},
});
