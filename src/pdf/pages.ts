/**
 * Reads page numbers back out of a printed PDF with Obsidian's bundled pdf.js.
 * Chromium writes one named destination per element `id`, so the TOC can look
 * up the page of any anchor it links to.
 */

import * as fsp from "node:fs/promises";
import { loadPdfJs } from "obsidian";

export interface PdfPages {
	pageCount: number;
	/** Anchor id -> 1-based page number. */
	pageOf: Map<string, number>;
}

interface PdfDoc {
	numPages: number;
	getDestinations(): Promise<Record<string, unknown[]>>;
	getPageIndex(ref: unknown): Promise<number>;
}

interface PdfJs {
	getDocument(src: { data: Uint8Array }): { promise: Promise<PdfDoc>; destroy(): Promise<void> };
}

function pageKey(ref: unknown): string | null {
	if (ref && typeof ref === "object" && "num" in ref && "gen" in ref &&
		typeof ref.num === "number" && typeof ref.gen === "number") return `${ref.num}:${ref.gen}`;
	return null;
}

/** Only a TOC pass needs destinations. Resolve each requested page once. */
export async function readPdfPages(pdfPath: string, signal: AbortSignal, targets?: Iterable<string>): Promise<PdfPages> {
	const pdfjs = (await loadPdfJs()) as PdfJs;
	signal.throwIfAborted();
	const bytes = await fsp.readFile(pdfPath);
	signal.throwIfAborted();
	const data = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const task = pdfjs.getDocument({ data });
	let closing: Promise<void> | undefined;
	const close = () => { closing ??= task.destroy().catch(() => undefined); };
	signal.addEventListener("abort", close, { once: true });
	try {
		const doc = await task.promise;
		const pageOf = new Map<string, number>();
		if (!targets) return { pageCount: doc.numPages, pageOf };
		const dests = await doc.getDestinations();
		const seen = new Map<string, Promise<number>>();
		const names = Array.from(targets);
		let cursor = 0;
		const worker = async () => {
			while (cursor < names.length) {
				signal.throwIfAborted();
				const name = names[cursor++];
				const dest = dests[name];
				if (!Array.isArray(dest) || !dest.length) continue;
				try {
					const ref: unknown = dest[0];
					const key = pageKey(ref);
					const page = typeof ref === "number" ? Promise.resolve(ref)
						: (key && seen.get(key)) || doc.getPageIndex(ref);
					if (key) seen.set(key, page);
					const index = await page;
					if (Number.isInteger(index) && index >= 0 && index < doc.numPages) pageOf.set(name, index + 1);
				} catch {
					// A destination that does not resolve to a page is simply skipped.
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(8, names.length) }, worker));
		return { pageCount: doc.numPages, pageOf };
	} finally {
		signal.removeEventListener("abort", close);
		close();
		await closing;
	}
}
