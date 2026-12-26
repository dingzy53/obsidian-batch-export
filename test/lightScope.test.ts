// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { lightThemeOverrides } from "../src/render/lightScope";
import { createPrintContainer } from "../src/render/container";
import { DEFAULT_SETTINGS } from "../src/settingsModel";

const doc = globalThis.document;
afterEach(() => {
	vi.restoreAllMocks();
	doc.body.className = "";
});

it("measures the light palette without mutating the host or leaking dark-only values", () => {
	doc.body.className = "theme-dark test";
	const observer = new MutationObserver(() => {});
	observer.observe(doc.body, { attributes: true });
	vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
		const style = doc.createElement("div").style;
		style.setProperty("--text-normal", element === doc.body ? "white" : "black");
		if (element === doc.body) style.setProperty("--only-dark", "red");
		else expect(element.className).toBe("theme-light test");
		return style;
	});
	const result = lightThemeOverrides(doc.body);
	expect(result.get("--only-dark")).toBe("initial");
	expect(result.get("--text-normal")).toBe("black");
	expect(observer.takeRecords()).toEqual([]);
	observer.disconnect();
	expect(doc.querySelectorAll("body")).toHaveLength(1);
});

it("removes the probe and leaves no wrapper when theme calculation fails", () => {
	doc.body.className = "theme-dark";
	vi.spyOn(window, "getComputedStyle").mockReturnValueOnce(doc.body.style).mockImplementation(() => {
		throw new Error("theme failure");
	});
	expect(() => createPrintContainer(doc, DEFAULT_SETTINGS, 1)).toThrow("theme failure");
	expect(doc.querySelectorAll("body")).toHaveLength(1);
	expect(doc.querySelector(".batch-export-print")).toBeNull();
	expect(doc.body.className).toBe("theme-dark");
});
