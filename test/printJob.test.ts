import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CancelledError } from "../src/cancel";
import { sendPrint, type PrintOptions } from "../src/pdf/printJob";
import { publishPdf, appendScratchUpdate } from "../src/pdf/publish";

class Ipc extends EventEmitter {
	send = vi.fn();
}

let dir: string;
let options: PrintOptions;
beforeEach(async () => {
	vi.stubGlobal("window", globalThis);
	dir = await mkdtemp(join(tmpdir(), "batch-print-test-"));
	options = {
		filepath: join(dir, "pass.pdf"), pageSize: "A4", pageNumbers: true, scale: 1, timeoutMs: 1000,
		marginsMm: { top: 10, bottom: 10, left: 10, right: 10 },
	};
});

afterEach(async () => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	await rm(dir, { recursive: true, force: true });
});

it("drains a late reply before starting another pass and removes the late file", async () => {
	vi.useFakeTimers();
	const ipc = new Ipc();
	const timedOut = expect(sendPrint(ipc, options)).rejects.toThrow("timed out");
	await vi.advanceTimersByTimeAsync(1000);
	await timedOut;
	expect(vi.getTimerCount()).toBe(0);
	await expect(sendPrint(ipc, options)).rejects.toThrow("previous print");
	expect(ipc.send).toHaveBeenCalledOnce();
	await writeFile(options.filepath, "late");
	ipc.emit("print-to-pdf");
	vi.useRealTimers();
	await vi.waitFor(async () => expect(await readdir(dir)).toEqual([]));
	const next = sendPrint(ipc, options);
	expect(ipc.send).toHaveBeenCalledTimes(2);
	ipc.emit("print-to-pdf");
	await next;
	expect(ipc.listenerCount("print-to-pdf")).toBe(0);
});

it("stops waiting immediately on cancel and drains only the outstanding reply", async () => {
	const ipc = new Ipc();
	const controller = new AbortController();
	const pass = sendPrint(ipc, { ...options, signal: controller.signal });
	controller.abort();
	await expect(pass).rejects.toBeInstanceOf(CancelledError);
	await expect(sendPrint(ipc, options)).rejects.toThrow("previous print");
	ipc.emit("print-to-pdf");
	expect(ipc.listenerCount("print-to-pdf")).toBe(0);
	await expect(sendPrint(ipc, { ...options, signal: controller.signal })).rejects.toBeInstanceOf(CancelledError);
	expect(ipc.send).toHaveBeenCalledOnce();
});

it("removes the timer and listener when IPC throws synchronously", async () => {
	vi.useFakeTimers();
	const ipc = new Ipc();
	ipc.send.mockImplementationOnce(() => { throw new Error("send failed"); });
	await expect(sendPrint(ipc, options)).rejects.toThrow("send failed");
	expect(vi.getTimerCount()).toBe(0);
	expect(ipc.listenerCount("print-to-pdf")).toBe(0);
});

it("retains the printable PDF when writing a correction fails", async () => {
	const file = options.filepath;
	await writeFile(file, "print");
	await writeFile(file + ".fixed", "busy");
	const bytes = Buffer.from("corrected");
	await expect(appendScratchUpdate(file, bytes)).rejects.toMatchObject({ code: "EEXIST" });
	expect(await readFile(file, "utf8")).toBe("print");
	await rm(file + ".fixed");
	await appendScratchUpdate(file, bytes);
	expect(await readFile(file, "utf8")).toBe("printcorrected");
	expect(await readdir(dir)).toEqual(["pass.pdf"]);
});

it("keeps existing files on cancellation and never touches a sibling .part", async () => {
	const dest = join(dir, "user.pdf");
	await writeFile(options.filepath, "new");
	await writeFile(dest, "old");
	await writeFile(dest + ".part", "mine");
	await expect(publishPdf(options.filepath, dest, () => { throw new CancelledError(); })).rejects.toBeInstanceOf(CancelledError);
	expect(await readFile(dest, "utf8")).toBe("old");
	await publishPdf(options.filepath, dest, () => undefined);
	expect(await readFile(dest, "utf8")).toBe("new");
	expect(await readFile(dest + ".part", "utf8")).toBe("mine");
	expect((await readdir(dir)).sort()).toEqual(["pass.pdf", "user.pdf", "user.pdf.part"]);
});
