import { join, posix, win32 } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { nativeAbsolute, validOutput } from "../src/output";
import { visibleAppendix } from "../src/collect/graph";
import { mergeSettings } from "../src/settingsModel";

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

it("excludes stale and frontmatter-only appendix selections", () => {
	const ref = { sources: ["Note.md"], embeddedOnly: false, frontmatterOnly: false };
	const refs = new Map([["Visible", ref], ["Hidden", { ...ref, frontmatterOnly: true }]]);
	expect(visibleAppendix(new Set(["Absent", "Hidden", "Visible"]), refs)).toEqual(["Visible"]);
});

it("drops prior folder state when remembering is disabled", () => {
	expect(mergeSettings({ rememberTicks: false, folderState: { A: { ticked: ["Secret.md"] } } }).folderState).toEqual({});
});
