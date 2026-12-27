import * as fsp from "node:fs/promises";
import { CancelledError } from "../cancel";
import type { MarginsMm, PageSize } from "../settingsModel";

export interface PrintOptions {
	/** Absolute path the main process writes the PDF to. */
	filepath: string;
	pageSize: PageSize;
	marginsMm: MarginsMm;
	pageNumbers: boolean;
	/** Content scale factor, as Obsidian's "Downscale percent" / 100. */
	scale: number;
	timeoutMs: number;
	signal?: AbortSignal;
}

export interface IpcRenderer {
	listeners?(channel: string): unknown[];
	once(channel: string, listener: () => void): void;
	removeListener(channel: string, listener: () => void): void;
	send(channel: string, ...args: unknown[]): void;
}

const MM_PER_INCH = 25.4;
const FOOTER = `<div style="font-size:8px;width:100%;text-align:center;color:#555"><span class="pageNumber"></span> / <span class="totalPages"></span></div>`;

const CHANNEL = "print-to-pdf";
const pending = new WeakSet<IpcRenderer>();

/**
 * Electron replies without an ID. Keep a single listener until it does, even
 * after the caller has stopped waiting. A plugin reload can see the listener
 * through EventEmitter.listeners. A new request must never consume that reply.
 */
export function sendPrint(ipc: IpcRenderer, options: PrintOptions): Promise<void> {
	if (options.signal?.aborted) return Promise.reject(new CancelledError());
	if (pending.has(ipc) || ipc.listeners?.(CHANNEL).some((fn) => typeof fn === "function" && "batchExportPrint" in fn)) {
		return Promise.reject(new Error("Obsidian is still finishing a previous print. Try again after it finishes."));
	}
	pending.add(ipc);
	return new Promise<void>((resolve, reject) => {
		const { filepath, signal, timeoutMs } = options;
		let abandoned = false;
		const cleanup = () => {
			window.clearTimeout(timer);
			signal?.removeEventListener("abort", cancel);
		};
		const stop = (error: Error) => {
			abandoned = true;
			cleanup();
			reject(error instanceof Error ? error : new Error(String(error)));
		};
		const cancel = () => stop(new CancelledError());
		const timer = window.setTimeout(() => stop(new Error(`Printing timed out after ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
		const onDone = Object.assign(() => {
			pending.delete(ipc);
			cleanup();
			if (abandoned) {
				// Only ever a job-specific scratch path, never the user's PDF.
				void fsp.rm(filepath, { force: true }).catch(() => undefined);
			} else resolve();
		}, { batchExportPrint: true });
		signal?.addEventListener("abort", cancel, { once: true });
		try {
			ipc.once(CHANNEL, onDone);
			ipc.send(CHANNEL, {
				filepath: options.filepath,
				pageSize: options.pageSize,
				scale: options.scale,
				printBackground: true,
				// Chromium only emits /Outlines for a tagged PDF (found in the M0 spike).
				generateTaggedPDF: true,
				generateDocumentOutline: true,
				displayHeaderFooter: options.pageNumbers,
				headerTemplate: "<span></span>",
				footerTemplate: FOOTER,
				margins: {
					top: options.marginsMm.top / MM_PER_INCH,
					bottom: options.marginsMm.bottom / MM_PER_INCH,
					left: options.marginsMm.left / MM_PER_INCH,
					right: options.marginsMm.right / MM_PER_INCH,
				},
			});
		} catch (error) {
			pending.delete(ipc);
			ipc.removeListener(CHANNEL, onDone);
			cleanup();
			reject(error instanceof Error ? error : new Error(String(error)));
		}
	});
}
