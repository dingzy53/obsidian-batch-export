import { describe, expect, it } from "vitest";
import { alignHeadings, BLOCK_MARKER_RE, blockAnchor, blockMarker, headingAnchor, inToc, isOutlineLevel, normalizeTitle, noteAnchor, outlineTagLevel, repeatsTitle, tocLineLevel } from "../src/render/anchors";

const levels = (...items: number[]) => items.map((level) => ({ level, text: "" }));

describe("anchors", () => {
	it("builds ids", () => {
		expect(noteAnchor(3)).toBe("n3");
		expect(headingAnchor(3, 7)).toBe("n3-h7");
		expect(blockAnchor(2, "Example1")).toBe("n2-b-example1");
	});

	it("finds block markers, including ids with hyphens", () => {
		const s = `a ${blockMarker("Ex-1")} b ${blockMarker("x2")}`;
		expect(Array.from(s.matchAll(BLOCK_MARKER_RE), (m) => m[1])).toEqual(["Ex-1", "x2"]);
	});

	it("lists headings on the TOC down to its depth", () => {
		expect([0, 1].map((d) => inToc(2, d))).toEqual([false, false]);
		expect(inToc(1, 2)).toBe(true);
		expect(inToc(3, 3)).toBe(true);
		expect(inToc(4, 3)).toBe(false);
	});

	it("indents TOC lines by heading level", () => {
		expect([1, 2, 4, 6].map((l) => tocLineLevel(l, false))).toEqual([2, 2, 4, 6]);
		expect([1, 2, 4, 6].map((l) => tocLineLevel(l, true))).toEqual([3, 3, 5, 7]);
	});

	it("nests body headings under the note title in the outline", () => {
		expect([1, 2, 3, 6].map((l) => outlineTagLevel(l, false))).toEqual([2, 2, 3, 6]);
		expect([1, 2, 3, 6].map((l) => outlineTagLevel(l, true))).toEqual([3, 3, 4, 6]);
		// A note that keeps a body `#`: `##` stays below it.
		expect([1, 2, 3, 6].map((l) => outlineTagLevel(l, false, true))).toEqual([2, 3, 4, 6]);
		expect([1, 2, 3, 6].map((l) => outlineTagLevel(l, true, true))).toEqual([3, 4, 5, 6]);
		expect([1, 2, 4, 6].map((l) => tocLineLevel(l, false, true))).toEqual([2, 3, 5, 6]);
		expect([1, 2, 4, 6].map((l) => tocLineLevel(l, true, true))).toEqual([3, 4, 6, 7]);
	});

	it("normalizes heading text for title comparison", () => {
		expect(normalizeTitle("  Chapter\n  One ")).toBe("chapter one");
		expect(normalizeTitle(`Chapter One ${blockMarker("intro")}`)).toBe("chapter one");
	});

	it("detects a heading that repeats the note title or file name", () => {
		expect(repeatsTitle("Chapter One", ["Chapter One", "chapter-one"])).toBe(true);
		expect(repeatsTitle(" chapter   ONE ", ["Chapter One", "x"])).toBe(true);
		expect(repeatsTitle("chapter-one", ["Chapter One", "chapter-one"])).toBe(true);
		expect(repeatsTitle(`Chapter One ${blockMarker("a")}`, ["Chapter One"])).toBe(true);
		expect(repeatsTitle("Chapter Two", ["Chapter One", "chapter-one"])).toBe(false);
		expect(repeatsTitle("Chapter One extended", ["Chapter One"])).toBe(false);
		expect(repeatsTitle("", [""])).toBe(false);
	});

	it("outline levels", () => {
		expect(isOutlineLevel(1, 1)).toBe(false);
		expect(isOutlineLevel(1, 2)).toBe(true);
		expect(isOutlineLevel(3, 3)).toBe(true);
		expect(isOutlineLevel(4, 3)).toBe(false);
	});

	it("aligns identically when levels agree", () => {
		expect(alignHeadings(levels(2, 3, 4), levels(2, 3, 4))).toEqual([0, 1, 2]);
	});

	it("skips extra rendered headings (e.g. inside callouts) by level", () => {
		// the DOM has an extra h3 (index 1) that the cache does not list
		expect(alignHeadings(levels(2, 4), levels(2, 3, 4))).toEqual([0, 2]);
	});

	it("maps to null when a cache heading has no rendered counterpart", () => {
		expect(alignHeadings(levels(2, 3, 3), levels(2, 3))).toEqual([0, 1, null]);
	});

	it("skips plugin-injected headings and reserves the next named heading", () => {
		const headings = (...items: string[]) => items.map((text) => ({ level: 2, text }));
		expect(alignHeadings(headings("Real", "B"), headings("Injected", " REAL  ", "B"))).toEqual([1, 2]);
		expect(alignHeadings(headings("Lost", "B"), headings("B"))).toEqual([null, 0]);
		expect(alignHeadings(headings("X $y$"), headings("X y"))).toEqual([0]);
	});

	it("handles empty input", () => {
		expect(alignHeadings([], [])).toEqual([]);
	});
});
