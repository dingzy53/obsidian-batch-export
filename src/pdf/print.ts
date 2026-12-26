/**
 * Prints the main Obsidian window through the same `print-to-pdf` IPC that
 * Obsidian's own "Export to PDF" uses. The main process forwards the options
 * object to Electron's `webContents.printToPDF` unchanged and writes the
 * result to `filepath`.
 */

import * as fsp from "node:fs/promises";
import { sendPrint, type IpcRenderer, type PrintOptions } from "./printJob";

function getIpc(): IpcRenderer {
	const electron = require("electron") as { ipcRenderer?: IpcRenderer };
	if (!electron.ipcRenderer) throw new Error("Electron ipcRenderer is unavailable");
	return electron.ipcRenderer;
}

interface BrowserWindowLike {
	getBackgroundColor?(): string;
	setBackgroundColor?(color: string): void;
}

/** The Electron window that hosts this renderer, on desktop. */
function currentWindow(): BrowserWindowLike | null {
	try {
		const remote = require("@electron/remote") as { getCurrentWindow?: () => BrowserWindowLike };
		const win = remote.getCurrentWindow?.();
		if (win) return win;
	} catch (error) {
		console.error("[batch-export] Could not reach the Electron window.", error);
	}
	// Obsidian's own code uses this window handle for the frame appearance.
	return (window as unknown as { electronWindow?: BrowserWindowLike }).electronWindow ?? null;
}

/**
 * Runs `fn` while the native window background is white.
 *
 * Chromium's `printToPDF` paints the window's base background over the whole
 * page, before margins and `scale` apply. In dark mode that background is
 * `#1C1C1C`, so a transparent `html`/`body` still prints a dark page with
 * black text. CSS cannot reach this color; only the window can. The change is
 * invisible on screen because Obsidian's `body` paints an opaque background
 * over the window; with *translucent window* on, the window colour is
 * `#00000000` and is restored the same way.
 */
export async function withLightWindowBackground<T>(fn: () => Promise<T>): Promise<T> {
	const win = currentWindow();
	if (!win || typeof win.getBackgroundColor !== "function" || typeof win.setBackgroundColor !== "function") {
		return fn();
	}
	let previous: string | null = null;
	try {
		previous = win.getBackgroundColor() ?? null;
	} catch (error) {
		console.error("[batch-export] Could not read the window background.", error);
	}
	if (previous === null || previous.toLowerCase() === "#ffffff") return fn();
	try {
		win.setBackgroundColor("#ffffff");
	} catch (error) {
		console.error("[batch-export] Could not change the window background.", error);
		return fn();
	}
	try {
		return await fn();
	} finally {
		try {
			win.setBackgroundColor(previous);
		} catch (error) {
			console.error("[batch-export] Could not restore the window background.", error);
		}
	}
}

export async function printToPdf(options: PrintOptions): Promise<void> {
	const ipc = getIpc();
	await fsp.rm(options.filepath, { force: true });

	await withLightWindowBackground(() => sendPrint(ipc, options));

	// The main process answers even when printToPDF threw, so a missing or
	// empty file is the real failure signal.
	const stat = await fsp.stat(options.filepath).catch(() => null);
	if (!stat || stat.size === 0) throw new Error("Obsidian did not produce a PDF (printToPDF failed)");
}
