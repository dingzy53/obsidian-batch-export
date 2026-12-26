// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { App, TFile } from "obsidian";
import type { RenderedNote } from "../src/render/renderNotes";
import { keepShortCallouts } from "../src/render/keepCallouts";
import { postprocess } from "../src/render/postprocess";
import { blockMarker } from "../src/render/anchors";

const doc = globalThis.document;

function add(parent: HTMLElement, tag: string, text = ""): HTMLElement {
	const el = doc.createElement(tag);
	el.textContent = text;
	parent.appendChild(el);
	return el;
}

function noteFixture() {
	const section = add(doc.body, "section");
	const body = add(section, "div");
	body.className = "be-note-body";
	const note: RenderedNote = {
		section, file: { path: "Note.md", basename: "Note" } as TFile,
		title: "Note", appendix: false, index: 0, markedBlocks: ["id"],
	};
	const app = { metadataCache: { getFileCache: () => ({}) } } as unknown as App;
	const run = (hideTags = false) => postprocess(app, [note], { outlineDepth: 3, hideTags });
	return { section, body, note, run };
}

afterEach(() => doc.body.replaceChildren());

describe("PDF block anchors", () => {
	it.each([["blockquote", "p"], ["ul", "li"], ["ol", "li"]])("retains earlier content in %s", (container, child) => {
		const { body, run } = noteFixture();
		const prior = add(body, "p", "Earlier");
		const holder = add(body, container);
		const target = add(holder, child, "Important");
		const empty = add(holder, child);
		add(empty, "p", blockMarker("id"));
		run();
		expect(holder.isConnected).toBe(true);
		expect(holder.textContent).toBe("Important");
		expect(target.id).toBe("n0-b-id");
		expect(prior.id).toBe("");
		expect(empty.isConnected).toBe(false);
	});

	it.each(["canvas", "iframe", "video", "audio", "img", "svg"])("keeps %s when a marker is its only text", (tag) => {
		const { body, run } = noteFixture();
		add(body, "p", "Earlier");
		const holder = add(body, "blockquote");
		const media = add(holder, tag);
		add(holder, "p", blockMarker("id"));
		run();
		expect(media.isConnected).toBe(true);
		expect(body.querySelector("#n0-b-id")).toBeTruthy();
	});

	it("removes only standalone marker paragraphs and leaves unrelated literal markers alone", () => {
		const { body, run } = noteFixture();
		const paragraph = add(body, "p", "Text BEBLOCK-literal-END");
		add(body, "p", blockMarker("id"));
		run();
		expect(body.children.length).toBe(1);
		expect(paragraph.textContent).toBe("Text BEBLOCK-literal-END");
		expect(paragraph.id).toBe("n0-b-id");
	});
});

it("reads every callout height before changing layout", () => {
	const { body } = noteFixture();
	const heights = [80, 400, 10];
	for (const height of heights) {
		const callout = add(body, "div");
		callout.className = "callout";
		callout.getBoundingClientRect = () => {
			expect(body.querySelector(".be-keep")).toBeNull();
			return { height } as DOMRect;
		};
	}
	expect(keepShortCallouts(body, 600)).toBe(2);
	expect(body.querySelectorAll(".be-keep")).toHaveLength(2);
});

it("opens embedded callout bodies before measuring them", () => {
	const { body, run } = noteFixture();
	const callout = add(add(body, "li"), "div");
	callout.className = "callout is-collapsed";
	const content = add(callout, "div", "Content");
	content.className = "callout-content";
	content.setAttribute("style", "display: none; color: inherit");
	content.hidden = true;
	run();
	expect(content.hidden).toBe(false);
	expect(content.style.display).toBe("");
	expect(content.style.color).toBe("inherit");
	expect(callout.classList.contains("is-collapsed")).toBe(false);
});

it("resolves relative links through nested embeds and counts missing subpaths separately", () => {
	const { body, note } = noteFixture();
	const sources: string[] = [];
	const app = { metadataCache: {
		getFileCache: () => ({}),
		getFirstLinkpathDest(path: string, source: string) {
			sources.push(source);
			return { path: path === "Target" ? "Note.md" : path + ".md" };
		},
	} } as unknown as App;
	const outer = add(body, "div");
	outer.className = "internal-embed";
	outer.setAttribute("src", "Outer#details");
	const nested = add(outer, "div");
	nested.className = "internal-embed";
	nested.setAttribute("src", "Inner");
	for (const suffix of ["#absent", "#^missing"]) {
		const link = add(nested, "a");
		link.className = "internal-link";
		link.setAttribute("data-href", "Target" + suffix);
	}
	const result = postprocess(app, [note], { outlineDepth: 3, hideTags: false });
	expect(sources).toEqual(["Note.md", "Outer.md", "Inner.md", "Note.md", "Outer.md", "Inner.md"]);
	expect(result).toMatchObject({ unresolvedBlocks: 1, unresolvedHeadings: 1, unalignedHeadings: 0, rewrittenLinks: 2 });
	expect(nested.querySelectorAll('a[href="#n0"]')).toHaveLength(2);
});

it("prunes tag-only headings and lists but keeps media with tags", () => {
	const { body, run } = noteFixture();
	const item = add(add(body, "ul"), "li");
	const heading = add(body, "h3");
	const paragraph = add(body, "p");
	const canvas = add(paragraph, "canvas");
	for (const el of [add(item, "p"), heading, paragraph]) add(el, "a", "#tag").className = "tag";
	run(true);
	expect(body.querySelector("ul, h3, .be-heading, a.tag")).toBeNull();
	expect(canvas.isConnected).toBe(true);
});
