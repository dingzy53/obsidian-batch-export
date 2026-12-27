/**
 * Markdown text transforms applied to an in-memory copy of a note.
 * Pure: no `import "obsidian"`. The vault file is never touched.
 */

import { blockMarker } from "./anchors";

/** A backtick fence has no backtick in its info string: "```code```" is inline code. */
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
const CALLOUT_FOLD = /^((?: {0,3}>[ \t]?)+[ \t]*\[![^\]]+\])[+-](?=\s|$)/;
const LIST = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/;

/** Unfold callouts outside code, including nested quotes and list items. */
export function unfoldCallouts(markdown: string): string {
	const lines = markdown.split("\n");
	let fence: { mark: string; depth: number; indent: number } | null = null;
	let indent = 0;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const list = !fence && LIST.exec(line);
		if (list) indent = list[0].length;
		else if (line.trim() && !line.startsWith(" ".repeat(indent))) indent = 0;
		const content = line.slice(indent);
		const prefix = /^(?: {0,3}>[ \t]?)+/.exec(content)?.[0] ?? "";
		const depth = prefix.split(">").length - 1;
		const body = content.slice(prefix.length);
		const mark = FENCE.exec(body)?.[1];

		if (fence && (depth < fence.depth || indent < fence.indent)) fence = null;
		if (fence) {
			if (depth === fence.depth && mark && mark.startsWith(fence.mark) && !body.slice(body.indexOf(mark) + mark.length).trim()) {
				fence = null;
			}
			continue;
		}
		if (mark) {
			fence = { mark, depth, indent };
			continue;
		}
		lines[i] = line.slice(0, indent) + content.replace(CALLOUT_FOLD, "$1");
	}
	return lines.join("\n");
}

/** Body of a note without its frontmatter, given Obsidian's `contentStart`. */
export function stripFrontmatter(markdown: string, contentStart: number): string {
	return markdown.slice(contentStart);
}

/** A `^blockid` from the metadata cache: its id and the offset just past the token. */
export interface BlockRef {
	id: string;
	endOffset: number;
}

/**
 * Replace each cached `^blockid` token with a text marker so the rendered
 * block can be found in the DOM. Obsidian already decided which tokens are
 * block ids when it built the cache, so only those exact offsets are touched.
 * A token that is not where the cache says (stale cache) is skipped.
 */
export function markBlockIds(markdown: string, blocks: BlockRef[]): { text: string; marked: string[] } {
	let text = markdown;
	const marked: string[] = [];
	const sorted = [...blocks].sort((a, b) => b.endOffset - a.endOffset);
	for (const { id, endOffset } of sorted) {
		const start = endOffset - 1 - id.length;
		if (start < 0 || text.slice(start, endOffset) !== `^${id}`) continue;
		text = text.slice(0, start) + blockMarker(id) + text.slice(endOffset);
		marked.push(id);
	}
	return { text, marked };
}
