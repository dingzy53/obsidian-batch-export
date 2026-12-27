import { join, posix, win32 } from "node:path";
import { homedir, tmpdir } from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { exportFailure, nativeAbsolute, saveDirectory, validOutput } from "../src/output";
import { visibleAppendix } from "../src/collect/graph";
import { isControlKey, mergeSettings } from "../src/settingsModel";

it("requires an absolute output path with a real PDF name", () => {
	expect(validOutput(join(tmpdir(), "report.PDF"))).toBe(true);
	for (const name of [".pdf", "  .pdf", "report.md", "report.pdf.txt", "x\0.pdf"]) {
		expect(validOutput(join(tmpdir(), name))).toBe(false);
	}
	expect(validOutput("relative.pdf")).toBe(false);
	expect(nativeAbsolute("C:\\reports", posix)).toBe(false);
	expect(nativeAbsolute("/home/reports", win32)).toBe(false);
	expect(nativeAbsolute("C:\\reports", win32)).toBe(true);
	expect(nativeAbsolute("\\\\server\\share\\reports", win32)).toBe(true);
});

it("reuses only a reachable save directory", async () => {
	const dir = await mkdtemp(join(tmpdir(), "batch-export-dir-test-"));
	const file = join(dir, "notes.pdf");
	const abort = new AbortController();
	const choose = (value: string) => saveDirectory(value, abort.signal, globalThis as unknown as Window);
	try {
		await writeFile(file, "pdf");
		expect(await choose(dir)).toBe(dir);
		expect(await choose(file)).toBe(homedir());
		expect(await choose(join(dir, "missing"))).toBe(homedir());
		abort.abort();
		expect(await choose(dir)).toBe(homedir());
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("explains locked destinations without losing the original error", () => {
	const err = Object.assign(new Error("rename failed"), { code: "EBUSY" });
	expect(exportFailure(err)).toMatch(/Close the PDF.*rename failed/);
	expect(exportFailure(new Error("Missing note"))).toBe("Missing note");
});

it("excludes stale and frontmatter-only appendix selections", () => {
	const ref = { sources: ["Note.md"], embeddedOnly: false, frontmatterOnly: false };
	const refs = new Map([["Visible", ref], ["Hidden", { ...ref, frontmatterOnly: true }]]);
	expect(visibleAppendix(new Set(["Absent", "Hidden", "Visible"]), refs)).toEqual(["Visible"]);
});

it("only accepts controls exposed by the settings tab and keeps folder names as data", () => {
	expect(isControlKey("tocDepth")).toBe(true);
	for (const name of ["folderState", "lastSaveDir", "unknown", "marginsMm.top"]) expect(isControlKey(name)).toBe(false);
	const settings = mergeSettings({ folderState: { ["__proto__"]: { ticked: ["Note.md"] } } });
	expect(settings.folderState["__proto__"].ticked).toEqual(["Note.md"]);
	expect(settings.folderState["constructor"]).toBeUndefined();
});

it("drops prior folder state when remembering is disabled", () => {
	expect(mergeSettings({ rememberTicks: false, folderState: { A: { ticked: ["Secret.md"] } } }).folderState).toEqual({});
});
