// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { CancelledError } from "../src/cancel";
import { settle } from "../src/render/settle";

const { finish } = vi.hoisted(() => ({ finish: vi.fn(async () => {}) }));
vi.mock("obsidian", () => ({ finishRenderMath: finish }));

const doc = globalThis.document;
const root = doc.createElement("div");
const never = () => new Promise<void>(() => {});
function host(whenSettled?: () => Promise<unknown>) {
	return (whenSettled ? { plugins: { plugins: { tikz: { api: { whenSettled } } } } } : {}) as App;
}

beforeEach(() => {
	vi.useFakeTimers();
	finish.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
	vi.useRealTimers();
	root.replaceChildren();
	Reflect.deleteProperty(doc, "fonts");
});

it.each(["math", "tikz", "quiet", "image", "font"])("aborts the %s wait and clears its timers", async (phase) => {
	if (phase === "math") finish.mockImplementationOnce(never);
	if (phase === "image") {
		const img = doc.createElement("img");
		Object.defineProperty(img, "complete", { value: false });
		root.appendChild(img);
	}
	if (phase === "font") Object.defineProperty(doc, "fonts", { value: { ready: never() }, configurable: true });
	const controller = new AbortController();
	const request = settle(host(phase === "tikz" ? never : undefined), root, 120000, controller.signal);
	const assertion = expect(request).rejects.toBeInstanceOf(CancelledError);
	await vi.advanceTimersByTimeAsync(phase === "image" || phase === "font" ? 700 : 10);
	controller.abort();
	await assertion;
	expect(vi.getTimerCount()).toBe(0);
});

it.each(["math", "tikz", "quiet"])("reports a %s deadline even without placeholder elements", async (phase) => {
	if (phase === "math") finish.mockImplementationOnce(never);
	const pending = settle(host(phase === "tikz" ? never : undefined), root, 200, new AbortController().signal);
	await vi.advanceTimersByTimeAsync(200);
	expect((await pending).timedOut).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

it("keeps exporting after a third-party renderer rejects", async () => {
	const pending = settle(host(() => Promise.reject(new Error("not ready"))), root, 5000, new AbortController().signal);
	await vi.advanceTimersByTimeAsync(600);
	expect(await pending).toMatchObject({ timedOut: false, renderFailed: true });
	expect(vi.getTimerCount()).toBe(0);
});

it("waits for image decoding and the document font set", async () => {
	const img = doc.createElement("img");
	let decoded!: () => void;
	let loaded!: () => void;
	const decode = vi.fn(() => new Promise<void>((resolve) => { decoded = resolve; }));
	img.decode = decode;
	root.appendChild(img);
	const ready = new Promise<void>((resolve) => { loaded = resolve; });
	Object.defineProperty(doc, "fonts", { value: { ready }, configurable: true });
	const done = vi.fn();
	const pending = settle(host(), root, 5000, new AbortController().signal);
	void pending.then(done);
	await vi.advanceTimersByTimeAsync(600);
	expect(decode).toHaveBeenCalledOnce();
	decoded();
	await vi.advanceTimersByTimeAsync(10);
	expect(done).not.toHaveBeenCalled();
	loaded();
	expect(await pending).toMatchObject({ timedOut: false, renderFailed: false });
	expect(vi.getTimerCount()).toBe(0);
});
