/**
 * Waits until everything that renders asynchronously inside the print
 * container has finished: MathJax, TikZ compiles, embeds, and whatever other
 * plugins (import-code, algo, mermaid) add late. Never waits forever.
 */

import { finishRenderMath } from "obsidian";
import type { App } from "obsidian";
import { bounded, CancelledError, DeadlineError } from "../cancel";

interface TikzApi {
	whenSettled(root: HTMLElement): Promise<{ errors: number }>;
}

export interface SettleResult {
	timedOut: boolean;
	renderFailed: boolean;
	/**
	 * True when the tikz plugin's `api` was missing while the export has TikZ
	 * diagrams and Obsidian is dark, the only case where they can come out dark.
	 */
	tikzApiMissing: boolean;
	embedsPending: number;
	tikzPending: number;
}

const QUIET_MS = 500;

function tikzApi(app: App): TikzApi | null {
	const plugins = (app as unknown as { plugins?: { plugins?: Record<string, { api?: TikzApi }> } }).plugins;
	return plugins?.plugins?.tikz?.api ?? null;
}

function pendingTikz(root: HTMLElement): number {
	return root.querySelectorAll(".tikz-loading").length;
}

/** Embeds Obsidian has not finished (it marks finished ones `is-loaded`). */
function pendingEmbeds(root: HTMLElement): number {
	return root.querySelectorAll(".internal-embed:not(.is-loaded)").length;
}

async function waitQuiet(root: HTMLElement, deadline: number, signal: AbortSignal, win: Window): Promise<void> {
	let timer = 0;
	let observer: MutationObserver | undefined;
	try {
		await bounded(() => new Promise<void>((resolve) => {
			const arm = (): void => {
				win.clearTimeout(timer);
				timer = win.setTimeout(() => {
					if (pendingTikz(root) || pendingEmbeds(root)) arm();
					else resolve();
				}, QUIET_MS);
			};
			observer = new MutationObserver(arm);
			observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
			arm();
		}), deadline, signal, win);
	} finally {
		observer?.disconnect();
		win.clearTimeout(timer);
	}
}

async function waitAssets(root: HTMLElement, deadline: number, signal: AbortSignal, win: Window): Promise<boolean> {
	const release: (() => void)[] = [];
	try {
		return await bounded(async () => {
			const images = Array.from(root.querySelectorAll("img"));
			const work = images.map(async (img) => {
				if (!img.complete) {
					img.loading = "eager";
					await new Promise<void>((resolve) => {
						const done = () => resolve();
						img.addEventListener("load", done, { once: true });
						img.addEventListener("error", done, { once: true });
						release.push(() => {
							img.removeEventListener("load", done);
							img.removeEventListener("error", done);
						});
						if (img.complete) done();
					});
				}
				await img.decode?.();
			});
			const fonts = root.ownerDocument.fonts;
			if (fonts) work.push(fonts.ready.then(() => undefined));
			const results = await Promise.allSettled(work);
			return results.some((result) => result.status === "rejected");
		}, deadline, signal, win);
	} finally {
		for (const cleanup of release) cleanup();
	}
}

export async function settle(app: App, root: HTMLElement, timeoutMs: number, signal: AbortSignal): Promise<SettleResult> {
	const win = root.ownerDocument.defaultView ?? window;
	const deadline = Date.now() + timeoutMs;
	const api = tikzApi(app);
	let timedOut = false;
	let renderFailed = false;
	const wait = async (start: () => Promise<unknown>): Promise<void> => {
		try {
			await bounded(start, deadline, signal, win);
		} catch (error) {
			if (error instanceof CancelledError || error instanceof DeadlineError) throw error;
			// A third-party renderer failure must not discard the rest of the PDF.
			renderFailed = true;
		}
	};
	try {
		await wait(() => finishRenderMath());
		if (api) await wait(() => api.whenSettled(root));
		await waitQuiet(root, deadline, signal, win);
		await wait(() => finishRenderMath());
		if (await waitAssets(root, deadline, signal, win)) renderFailed = true;
	} catch (error) {
		if (!(error instanceof DeadlineError)) throw error;
		timedOut = true;
	}

	const tikzPending = pendingTikz(root);
	const embedsPending = pendingEmbeds(root);
	return {
		timedOut: timedOut || tikzPending > 0 || embedsPending > 0,
		renderFailed,
		tikzApiMissing:
			api === null &&
			root.querySelectorAll(".tikz-container, .block-language-tikz").length > 0 &&
			root.ownerDocument.body.classList.contains("theme-dark"),
		embedsPending,
		tikzPending,
	};
}
