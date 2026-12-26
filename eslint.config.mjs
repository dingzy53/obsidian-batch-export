import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
	{
		ignores: ["eslint.review.config.mjs", "main.js", "node_modules/**", ".spike/**", ".obsidian-cache/**", "wdio.conf.mts", "scripts/**", "test/e2e/**", "test-vault/**"],
	},
	// The rules the community-plugin automated review runs. Includes ESLint
	// and typescript-eslint recommended.
	...obsidianmd.configs.recommended,
	{
		languageOptions: {
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mjs", "esbuild.config.mjs", "version-bump.mjs", "vitest.config.mts"],
				},
			},
		},
	},
	{
		files: ["**/*.ts"],
		rules: {
			// The codebase should not need `any`; AGENTS.md requires a comment
			// justifying any that appears.
			"@typescript-eslint/no-explicit-any": "error",
			"@typescript-eslint/no-unused-vars": [
				"error",
				{ argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
			],
		},
	},
]);
