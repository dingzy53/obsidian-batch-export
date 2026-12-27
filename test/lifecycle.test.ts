import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { CancelledError } from "../src/cancel";
import BatchExportPlugin from "../src/main";
import type { Reporter } from "../src/exporter";
import type { Selection } from "../src/ui/SelectModal";

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("obsidian", () => ({
	Plugin: class {
		addCommand() {}
		addSettingTab() {}
		registerEvent() {}
		async loadData() { return null; }
		async saveData() {}
	},
	Notice: class {},
}));
vi.mock("../src/settings", () => ({ BatchExportSettingTab: class {} }));
vi.mock("../src/ui/SummaryModal", () => ({ SummaryModal: class {} }));
vi.mock("../src/ui/SelectModal", () => ({ SelectModal: class {} }));
vi.mock("../src/collect/folder", () => ({
	collectModel: () => ({ folderName: "Folder", notes: [{ path: "A.md" }], titles: new Map() }),
	defaultTicks: () => ["A.md"],
}));
vi.mock("../src/exporter", async () => ({ runExport: run, CancelledError: (await import("../src/cancel")).CancelledError }));

const folder = { path: "Folder" };
const out = join(tmpdir(), "result.pdf");

async function plugin() {
	const mock = {
		vault: { getFolderByPath: () => folder, getFileByPath: () => ({ extension: "md", basename: "A" }) },
		workspace: { on: vi.fn() },
	};
	const owner = new BatchExportPlugin(mock as unknown as BatchExportPlugin["app"], {} as BatchExportPlugin["manifest"]);
	Object.assign(owner, { app: mock });
	await owner.onload();
	run.mockReset();
	return owner;
}

describe("export lifetime", () => {
	it("locks out another request while settings are being saved", async () => {
		const owner = await plugin();
		let finish!: () => void;
		const save = vi.spyOn(owner, "saveData").mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
		const submit = owner as unknown as { runFromSelection(dir: typeof folder, value: Selection): Promise<void> };
		const pending = submit.runFromSelection(folder, {
			notes: ["A.md"], appendix: [], order: ["A.md"], outPath: out, indexPath: null, openAfter: false, tocDepth: 0,
		});
		await expect(owner.api.exportFolder("Folder", { out })).rejects.toThrow("already running");
		expect(save).toHaveBeenCalledOnce();
		owner.onunload();
		finish();
		await pending;
		expect(run).not.toHaveBeenCalled();
	});

	it("signals an active headless request and refuses new work after unload", async () => {
		const owner = await plugin();
		run.mockImplementation((_a: unknown, _b: unknown, _c: unknown, reporter: Reporter) =>
			new Promise((_resolve, reject) => reporter.signal.addEventListener("abort", () => reject(new CancelledError()))));
		const pending = owner.api.exportFolder("Folder", { out });
		owner.onunload();
		await expect(pending).rejects.toBeInstanceOf(CancelledError);
		await expect(owner.api.exportFolder("Folder", { out })).rejects.toBeInstanceOf(CancelledError);
		expect(run).toHaveBeenCalledOnce();
	});

	it("rejects empty or invalid requests before starting a render and releases the lock", async () => {
		const owner = await plugin();
		await expect(owner.api.exportFolder("Folder", { out, ticked: [] })).rejects.toThrow("one note");
		await expect(owner.api.exportFolder("Folder", { out: "relative.pdf" })).rejects.toThrow("absolute");
		await expect(owner.api.exportFolder("Folder", { out, tocDepth: 9 })).rejects.toThrow("depth");
		expect(run).not.toHaveBeenCalled();
	});
});
