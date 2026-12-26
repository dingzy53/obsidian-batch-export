/**
 * Id scheme for exported anchors and heading alignment.
 * Pure: no `import "obsidian"`.
 */

export function noteAnchor(noteIndex: number): string {
	return `n${noteIndex}`;
}

export function headingAnchor(noteIndex: number, domIndex: number): string {
	return `n${noteIndex}-h${domIndex}`;
}

/** Block ids are case-insensitive in Obsidian, so the anchor is lowercased. */
export function blockAnchor(noteIndex: number, blockId: string): string {
	return `n${noteIndex}-b-${blockId.toLowerCase()}`;
}

/**
 * Plain-text stand-in for a `^blockid` token. Nothing in it is markdown, math
 * or HTML syntax, so it reaches the DOM as literal text and can be found there.
 */
export function blockMarker(blockId: string): string {
	return `BEBLOCK-${blockId}-END`;
}

export const BLOCK_MARKER_RE = /BEBLOCK-([A-Za-z0-9-]+?)-END/g;

/** Heading elements deeper than the outline depth are demoted to styled divs. */
export function isOutlineLevel(level: number, outlineDepth: number): boolean {
	return outlineDepth >= 2 && level <= outlineDepth;
}

/** Whether a heading of this level is listed on a TOC of the given depth (0 = no TOC, 1 = notes only). */
export function inToc(level: number, tocDepth: number): boolean {
	return tocDepth >= 2 && level <= tocDepth;
}

/**
 * Level of a body heading below the note title, before the appendix shift.
 * When the note keeps a body `#` (`nest`), every body heading moves down one
 * level so `##` stays under `#`; otherwise `#` and `##` both sit at level 2.
 */
function bodyLevel(level: number, nest: boolean): number {
	return nest ? level + 1 : Math.max(2, level);
}

/** Indent level (`be-toc-l{n}`) of a heading line; note titles are l1 (l2 in the appendix). */
export function tocLineLevel(level: number, appendix: boolean, nest = false): number {
	return Math.min(6, bodyLevel(level, nest)) + (appendix ? 1 : 0);
}

/** Outline tag level of a body heading: it nests under the note title, like `tocLineLevel`. */
export function outlineTagLevel(level: number, appendix: boolean, nest = false): number {
	return Math.min(6, bodyLevel(level, nest) + (appendix ? 1 : 0));
}

/** Heading text compared case- and whitespace-insensitively, without block markers. */
export function normalizeTitle(text: string): string {
	return text.replace(BLOCK_MARKER_RE, " ").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Whether a heading's text repeats one of the note's names (its title or file name). */
export function repeatsTitle(headingText: string, names: string[]): boolean {
	const text = normalizeTitle(headingText);
	return text !== "" && names.some((name) => normalizeTitle(name) === text);
}

interface Heading {
	level: number;
	text: string;
}

/**
 * Prefer a matching title over a heading injected at the same level by a
 * callout or plugin. Math, links and other rendered markup can change text,
 * so retain the level fallback unless it would take a later exact match.
 */
export function alignHeadings(cache: Heading[], rendered: Heading[]): (number | null)[] {
	const key = (heading: Heading) => `${heading.level}:${normalizeTitle(heading.text)}`;
	const lastCacheIndex = new Map(cache.map((heading, i) => [key(heading), i]));
	const names = rendered.map(key);
	let cursor = 0;
	return cache.map((heading, i) => {
		let candidate = names.indexOf(key(heading), cursor);
		if (candidate < 0) {
			for (let j = cursor; j < rendered.length; j++) {
				if ((lastCacheIndex.get(names[j]) ?? -1) > i) break;
				if (rendered[j].level === heading.level) {
					candidate = j;
					break;
				}
			}
		}
		if (candidate < 0) return null;
		cursor = candidate + 1;
		return candidate;
	});
}
