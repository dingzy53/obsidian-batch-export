// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { renderLinkMath } from "../src/render/linkMath";

vi.mock("obsidian", () => ({
	renderMath: (tex: string) => {
		if (tex === "bad") throw new Error("invalid math");
		return globalThis.document.createTextNode("math:" + tex);
	},
}));

it("renders only link prose and preserves literal URLs, code and invalid math", () => {
	const doc = globalThis.document;
	const root = doc.createElement("div");
	const url = doc.createElement("a");
	url.className = "external-link";
	url.textContent = "https://example.org/$x$";
	url.setAttribute("href", url.textContent);
	const link = doc.createElement("a");
	link.className = "internal-link";
	const code = doc.createElement("code");
	code.textContent = "$code$";
	link.append(code, " $x$ $bad$");
	root.append(url, link);
	expect(renderLinkMath(root)).toBe(1);
	expect(link.textContent).toBe("$code$ math:x $bad$");
	expect(url.textContent).toBe("https://example.org/$x$");
});
