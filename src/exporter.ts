/**
 * The export pipeline: render -> settle -> post-process -> print twice (so the
 * TOC can show page numbers) -> report. Never writes into the vault; scratch
 * files live in the OS temp directory.
 */

import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Component, finishRenderMath } from "obsidian";
import { bounded, CancelledError, DeadlineError } from "./cancel";
export { CancelledError } from "./cancel";
import type { App, TFile } from "obsidian";
import { createPrintContainer, type PrintContainer } from "./render/container";
import { keepShortCallouts } from "./render/keepCallouts";
import { renderLinkMath } from "./render/linkMath";
import { postprocess } from "./render/postprocess";
import { renderNotes, type NoteToRender } from "./render/renderNotes";
import { settle } from "./render/settle";
import { buildToc, currentNumbers, fillPageNumbers } from "./render/toc";
import { fixNamedDests, type DestGeometry } from "./pdf/fixDests";
import { publishPdf, appendScratchUpdate } from "./pdf/publish";
import { readPdfPages } from "./pdf/pages";
import { printToPdf, withLightWindowBackground } from "./pdf/print";
import { pageContentHeightPx, resolveScale, type BatchExportSettings } from "./settingsModel";

export interface ExportRequest {
	title: string;
	/** Main notes first, in order. */
	notes: { file: TFile; title: string }[];
	/** External notes for the appendix, in order. */
	appendix: { file: TFile; title: string }[];
	outPath: string;
	/** 0 = no TOC, 1 = note titles, N = titles + headings down to level N. */
	tocDepth: number;
}

export interface ExportResult {
	outPath: string;
	notes: number;
	appendix: number;
	pages: number;
	tikzErrors: { title: string; count: number }[];
	embedsPending: number;
	tikzPending: number;
	timedOut: boolean;
	renderFailed: boolean;
	tikzApiMissing: boolean;
	deadLinks: number;
	unalignedHeadings: number;
	unresolvedHeadings: number;
	unresolvedBlocks: number;
	/** The named destinations could not be corrected (see `pdf/fixDests.ts`). */
	destsUnfixed: boolean;
	tocUnstable: boolean;
}

export interface Reporter {
	signal: AbortSignal;
	set(text: string): void;
}

const MAX_PRINT_PASSES = 3;
const PT_PER_MM = 72 / 25.4;
/** finishRenderMath only flushes a stylesheet; never wait longer than this. */
const LINK_MATH_TIMEOUT_MS = 10_000;

/** Corrects the named destinations in place. False when the file could not be patched. */
async function correctDestinations(file: string, geometry: DestGeometry): Promise<boolean> {
	try {
		const result = fixNamedDests(await fsp.readFile(file), geometry);
		if (result.update) await appendScratchUpdate(file, result.update);
		return result.update !== null || result.reason === "no-dests";
	} catch (error) {
		console.error("[batch-export] Could not correct link targets.", error);
		return false;
	}
}

export async function runExport(
	app: App,
	settings: BatchExportSettings,
	request: ExportRequest,
	reporter: Reporter,
): Promise<ExportResult> {
	if (reporter.signal.aborted) throw new CancelledError();
	const obsidianPdf = (app.vault as unknown as { getConfig?(key: string): unknown }).getConfig?.("pdfExportSettings") as
		| { downscalePercent?: unknown }
		| undefined;
	const scale = resolveScale(settings.scalePercent, obsidianPdf?.downscalePercent);
	// These two can fail, so they run before anything that needs cleaning up.
	await fsp.mkdir(path.dirname(request.outPath), { recursive: true });
	const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), "batch-export-"));
	// Electron sends print-to-pdf from the main renderer even if the
	// checklist was opened in a pop-out. Use the same document throughout.
	const doc = app.workspace.rootSplit.doc;
	const previousTitle = doc.title;
	const win = app.workspace.rootSplit.win;
	const timeoutMs = settings.renderTimeoutSec * 1000;
	const component = new Component();
	let container: PrintContainer | undefined;
	const check = (): void => {
		if (reporter.signal.aborted) throw new CancelledError();
	};

	try {
		check();
		component.load();
		container = createPrintContainer(doc, settings, scale);
		doc.body.addClass("batch-export-printing");
		doc.documentElement.addClass("batch-export-printing");

		const toRender: NoteToRender[] = [
			...request.notes.map((n) => ({ ...n, appendix: false })),
			...request.appendix.map((n) => ({ ...n, appendix: true })),
		];

		reporter.set("Rendering notes…");
		const rendered = await renderNotes(
			app,
			container.root,
			component,
			toRender,
			(done, total, title) => reporter.set(done === total ? "Rendered notes" : `Rendering ${done + 1}/${total}: ${title}`),
			reporter.signal,
			timeoutMs,
		);
		check();

		reporter.set("Waiting for math, diagrams and embeds…");
		const settled = await settle(app, container.root, timeoutMs, reporter.signal);
		check();

		// After settle, so links inside late embeds are included; before
		// post-processing, so dead links, the TOC and the accessibility pruning
		// all see the rendered math.
		if (renderLinkMath(container.root) > 0) {
			try {
				await bounded(() => finishRenderMath(), Date.now() + LINK_MATH_TIMEOUT_MS, reporter.signal, win);
			} catch (error) {
				if (error instanceof CancelledError) throw error;
				if (error instanceof DeadlineError) settled.timedOut = true;
				else settled.renderFailed = true;
			}
			check();
		}

		reporter.set("Preparing outline and links…");
		const stats = postprocess(app, rendered, { outlineDepth: settings.outlineDepth, hideTags: settings.hideTags });
		const toc = buildToc(container.root, rendered, stats.structure, request.tocDepth);
		keepShortCallouts(container.root, pageContentHeightPx(settings.pageSize, settings.marginsMm, scale));

		const tikzErrors = rendered
			.map((n) => ({ title: n.title, count: n.section.querySelectorAll(".tikz-error").length }))
			.filter((e) => e.count > 0);

		// Chromium takes the PDF /Title from the page title.
		doc.title = request.title;

		const printBase = {
			pageSize: settings.pageSize,
			marginsMm: settings.marginsMm,
			pageNumbers: settings.pageNumbers,
			scale,
			timeoutMs,
			signal: reporter.signal,
		};
		let pages = 0;
		let stable = true;
		const tmpPdf = path.join(scratch, "pass.pdf");
		const finalTmp = path.join(scratch, "final.pdf");

		const readPages = async (file: string, targets?: Iterable<string>) => {
			const controller = new AbortController();
			try {
				return await bounded(() => readPdfPages(file, controller.signal, targets), Date.now() + timeoutMs, reporter.signal, win);
			} finally {
				// Also release the pdf.js worker when the deadline wins the race.
				controller.abort();
			}
		};
		await withLightWindowBackground(async () => {
			if (toc) {
				stable = false;
				for (let pass = 1; pass <= MAX_PRINT_PASSES; pass++) {
					check();
					reporter.set(`Printing (pass ${pass}/${MAX_PRINT_PASSES})…`);
					await printToPdf({
						filepath: tmpPdf,
						...printBase,
					});
					check();
					const before = currentNumbers(toc);
					const found = await readPages(tmpPdf, before.keys());
					check();
					pages = found.pageCount;
					fillPageNumbers(toc, found.pageOf);
					const after = currentNumbers(toc);
					stable = [...after].every(([id, text]) => before.get(id) === text);
					if (stable) {
						// The numbers printed in this pass already match reality.
						await fsp.copyFile(tmpPdf, finalTmp);
						check();
						break;
					}
				}
				if (!stable) {
					check();
					// Best effort: ship the last pass with the freshest numbers.
					reporter.set("Printing final copy…");
					await printToPdf({
						filepath: finalTmp,
						...printBase,
					});
					check();
					pages = (await readPages(finalTmp)).pageCount;
					check();
				}
			} else {
				check();
				reporter.set("Printing…");
				await printToPdf({
					filepath: finalTmp,
					...printBase,
				});
				check();
				pages = (await readPages(finalTmp)).pageCount;
				check();
			}
		});

		check();
		reporter.set("Correcting link targets…");
		const destsFixed = await correctDestinations(finalTmp, {
			scale,
			marginTopPt: settings.marginsMm.top * PT_PER_MM,
			marginLeftPt: settings.marginsMm.left * PT_PER_MM,
		});
		check();
		await publishPdf(finalTmp, request.outPath, check);

		return {
			outPath: request.outPath,
			notes: request.notes.length,
			appendix: request.appendix.length,
			pages,
			tikzErrors,
			embedsPending: settled.embedsPending,
			tikzPending: settled.tikzPending,
			timedOut: settled.timedOut || rendered.some((note) => note.timedOut),
			renderFailed: settled.renderFailed,
			tikzApiMissing: settled.tikzApiMissing,
			deadLinks: stats.deadLinks,
			unalignedHeadings: stats.unalignedHeadings,
			unresolvedHeadings: stats.unresolvedHeadings,
			unresolvedBlocks: stats.unresolvedBlocks,
			destsUnfixed: !destsFixed,
			tocUnstable: toc !== null && !stable,
		};
	} finally {
		doc.title = previousTitle;
		doc.body.removeClass("batch-export-printing");
		doc.documentElement.removeClass("batch-export-printing");
		try {
			container?.dispose();
		} finally {
			try {
				component.unload();
			} finally {
				await fsp.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
			}
		}
	}
}
