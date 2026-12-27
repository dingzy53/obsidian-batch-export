import { expect, it, vi } from "vitest";
import { readPdfPages } from "../src/pdf/pages";

const pdf = vi.hoisted(() => ({
	getDocument: vi.fn(),
	getDestinations: vi.fn(),
	getPageIndex: vi.fn(),
	destroy: vi.fn(async () => undefined),
}));
vi.mock("obsidian", () => ({ loadPdfJs: async () => pdf }));

it("skips destination RPCs on count-only passes and shares repeated page refs", async () => {
	const controller = new AbortController();
	pdf.getDocument.mockReturnValue({ promise: Promise.resolve({ ...pdf, numPages: 3 }), destroy: pdf.destroy });
	const count = await readPdfPages("manifest.json", controller.signal);
	expect(count.pageCount).toBe(3);
	expect(pdf.getDestinations).not.toHaveBeenCalled();
	pdf.getDestinations.mockResolvedValue({
		first: [{ num: 42, gen: 0 }], also: [{ num: 42, gen: 0 }], unneeded: [{ num: 6, gen: 0 }],
		zero: [0], invalid: [3], missing: [],
	});
	pdf.getPageIndex.mockResolvedValue(1);
	const { pageOf } = await readPdfPages("manifest.json", controller.signal, ["first", "also", "zero", "invalid", "missing"]);
	expect(Object.fromEntries(pageOf)).toEqual({ first: 2, also: 2, zero: 1 });
	expect(pdf.getPageIndex).toHaveBeenCalledTimes(1);
	expect(pdf.destroy).toHaveBeenCalledTimes(2);
});

it("destroys an abandoned pdf.js loading task exactly once", async () => {
	const controller = new AbortController();
	let stop!: (reason: Error) => void;
	const promise = new Promise<never>((_, reject) => { stop = reject; });
	const destroy = vi.fn(async () => stop(new Error("abandoned")));
	pdf.getDocument.mockImplementationOnce(() => {
		queueMicrotask(() => controller.abort());
		return { promise, destroy };
	});
	await expect(readPdfPages("manifest.json", controller.signal)).rejects.toThrow("abandoned");
	expect(destroy).toHaveBeenCalledOnce();
});
