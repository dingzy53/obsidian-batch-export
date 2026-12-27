/**
 * Corrects the positions of Chromium's named destinations.
 *
 * `printToPDF` writes each `/XYZ` destination in unscaled content-box
 * coordinates: it ignores the print `scale` and the page margins (the
 * `/Outlines` entries are right). With scale 0.8 a link to the bottom of a
 * page lands about a fifth of a page too low. This module maps every entry back
 * to page coordinates and appends the corrected `/Dests` dictionary as an
 * incremental update, so nothing else in the file moves.
 *
 * Pure: no `import "obsidian"`. All string work is latin1, so offsets are bytes.
 */

import { Buffer } from "node:buffer";

export interface DestGeometry {
	/** The `scale` passed to `printToPDF`. */
	scale: number;
	marginTopPt: number;
	marginLeftPt: number;
}

export type FixDestsResult = { update: Buffer; fixed: number } | { update: null; reason: "no-dests" | "unsupported" };

const ENTRY = /(\/[^\s[\]<>()/%]+)\s*\[\s*(\d+) (\d+) R\s*\/XYZ\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+|null)\s*\]/g;

function num(n: number): string {
	return String(Math.round(n * 100) / 100);
}

/** Byte offsets of in-use objects from a single classic xref table. */
function readXref(text: string, at: number): Map<number, number> | null {
	if (!text.startsWith("xref", at)) return null;
	const offsets = new Map<number, number>();
	const sub = /(\d+) (\d+)\s*\n/y;
	const entry = /(\d{10}) (\d{5}) ([nf])\s*\r?\n/y;
	let pos = text.indexOf("\n", at) + 1;
	for (;;) {
		sub.lastIndex = pos;
		const head = sub.exec(text);
		if (!head) break;
		let id = Number(head[1]);
		const count = Number(head[2]);
		pos = sub.lastIndex;
		for (let k = 0; k < count; k++, id++) {
			entry.lastIndex = pos;
			const e = entry.exec(text);
			if (!e) return null;
			if (e[3] === "n") offsets.set(id, Number(e[1]));
			pos = entry.lastIndex;
		}
	}
	return text.startsWith("trailer", pos) ? offsets : null;
}

function objectBody(input: Buffer, offsets: Map<number, number>, id: number): string | null {
	const at = offsets.get(id);
	const header = `${id} 0 obj`;
	if (at === undefined || input.toString("latin1", at, at + header.length) !== header) return null;
	const end = input.indexOf("endobj", at);
	return end < 0 ? null : input.toString("latin1", at + header.length, end);
}

/** A page may inherit MediaBox through its /Pages ancestors. */
function pageHeight(input: Buffer, offsets: Map<number, number>, id: number): number | null {
	const visited = new Set<number>();
	while (!visited.has(id)) {
		visited.add(id);
		const body = objectBody(input, offsets, id);
		if (!body) break;
		const box = /\/MediaBox\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/.exec(body);
		if (box) {
			const height = Number(box[4]) - Number(box[2]);
			return Number.isFinite(height) && height > 0 ? height : null;
		}
		if (/\/MediaBox\b/.test(body)) break;
		const parent = /\/Parent\s+(\d+)\s+0\s+R\b/.exec(body);
		if (!parent) break;
		id = Number(parent[1]);
	}
	return null;
}

/** Return only the bytes to append. Keep image and font streams out of JS strings. */
export function fixNamedDests(input: Buffer, geometry: DestGeometry): FixDestsResult {
	const unsupported = { update: null, reason: "unsupported" } as const;

	const start = input.lastIndexOf("startxref");
	if (start < 0) return unsupported;
	const tail = /^startxref\s+(\d+)\s+%%EOF\s*$/.exec(input.toString("latin1", start));
	if (!tail || !Number.isFinite(geometry.scale) || geometry.scale <= 0) return unsupported;
	const xrefAt = Number(tail[1]);
	if (!Number.isSafeInteger(xrefAt) || xrefAt >= start) return unsupported;
	const text = input.toString("latin1", xrefAt);
	const offsets = readXref(text, 0);
	if (!offsets) return unsupported;

	const trailerAt = text.indexOf("trailer");
	const trailerEnd = text.indexOf("startxref", trailerAt);
	const trailer = text.slice(trailerAt + "trailer".length, trailerEnd).trim();
	// An already-updated file is left alone, which also makes this idempotent.
	if (!trailer.startsWith("<<") || !trailer.endsWith(">>") || /\/(?:Prev|XRefStm|Encrypt)\b/.test(trailer)) return unsupported;

	const root = /\/Root (\d+) 0 R/.exec(trailer);
	const catalog = root ? objectBody(input, offsets, Number(root[1])) : null;
	if (!catalog) return unsupported;
	const destsRef = /\/Dests\s+(\d+)\s+0\s+R\b/.exec(catalog);
	if (!destsRef) {
		if (/\/(?:Dests|Names)\b/.test(catalog)) return unsupported;
		return { update: null, reason: "no-dests" };
	}
	const destsId = Number(destsRef[1]);
	const dests = objectBody(input, offsets, destsId);
	if (!dests) return unsupported;

	const heights = new Map<number, number>();
	const entries: string[] = [];
	for (const m of dests.matchAll(ENTRY)) {
		const [, name, page, gen, left, top, zoom] = m;
		const pageId = Number(page);
		let height = heights.get(pageId);
		if (height === undefined) {
			const inherited = pageHeight(input, offsets, pageId);
			if (inherited === null) return unsupported;
			height = inherited;
			heights.set(pageId, height);
		}
		const { scale: s, marginTopPt, marginLeftPt } = geometry;
		const newLeft = marginLeftPt + s * Number(left);
		const newTop = (1 - s) * height - marginTopPt + s * Number(top);
		if (gen !== "0" || !Number.isFinite(newLeft) || !Number.isFinite(newTop) || (zoom !== "null" && !Number.isFinite(Number(zoom)))) return unsupported;
		entries.push(`${name} [${page} ${gen} R /XYZ ${num(newLeft)} ${num(newTop)} ${zoom}]`);
	}
	// Never drop unknown entries when replacing the destination dictionary.
	if (entries.length === 0 || dests.replace(ENTRY, "").replace(/\s/g, "") !== "<<>>") return unsupported;

	let out = text.endsWith("\n") ? "" : "\n";
	const objAt = input.length + out.length;
	out += `${destsId} 0 obj\n<<${entries.join("\n")}>>\nendobj\n`;
	const newXrefAt = input.length + out.length;
	out += `xref\n0 1\n0000000000 65535 f \n${destsId} 1\n${String(objAt).padStart(10, "0")} 00000 n \n`;
	out += `trailer\n${trailer.slice(0, -2)}\n/Prev ${xrefAt}>>\nstartxref\n${newXrefAt}\n%%EOF\n`;
	return { update: Buffer.from(out, "latin1"), fixed: entries.length };
}
