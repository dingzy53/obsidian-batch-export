import * as path from "node:path";
import { Notice, Plugin, TFile, TFolder } from "obsidian";
import { collectModel, defaultTicks, type ExportModel } from "./collect/folder";
import { isSameOrder } from "./collect/order";
import { CancelledError, runExport, type ExportRequest, type ExportResult } from "./exporter";
import { BatchExportSettingTab } from "./settings";
import { DEFAULT_SETTINGS, mergeSettings, type BatchExportSettings } from "./settingsModel";
import { exportFailure, saveDirectory, validOutput } from "./output";
import { Progress } from "./ui/progress";
import { SelectModal, type Selection } from "./ui/SelectModal";
import { SummaryModal } from "./ui/SummaryModal";

export interface ExportFolderOptions {
	/** Absolute output path (must end in .pdf). */
	out: string;
	/** Vault paths to export, in order. `"default"` = every note the index lists. */
	ticked?: string[] | "default";
	/** Vault paths of external notes for the appendix. */
	appendix?: string[];
	/** Index note override; `null` for none. */
	index?: string | null;
	/** TOC depth: 0 = none, 1 = notes, N = notes + headings to level N. Default: the setting. */
	tocDepth?: number;
}

/** Public surface, used by `obsidian eval` for headless testing. */
export interface BatchExportApi {
	exportFolder(folderPath: string, options: ExportFolderOptions): Promise<ExportResult>;
	/** Plain-data view of what the modal would show. */
	inspect(folderPath: string): {
		index: string | null;
		notes: { path: string; title: string; inIndex: boolean }[];
	};
}

interface RemoteDialog {
	showSaveDialog(options: {
		defaultPath?: string;
		filters?: { name: string; extensions: string[] }[];
	}): Promise<{ canceled: boolean; filePath?: string }>;
}

interface ElectronShell {
	openPath(target: string): Promise<string>;
}

export default class BatchExportPlugin extends Plugin {
	settings: BatchExportSettings = { ...DEFAULT_SETTINGS };
	api!: BatchExportApi;
	private stopped = false;
	private lifetime = new AbortController();
	private active: AbortController | null = null;
	private progress: Progress | null = null;
	private checklist: SelectModal | null = null;
	private summary: SummaryModal | null = null;
	private saving = Promise.resolve();

	async onload(): Promise<void> {
		this.settings = mergeSettings(await this.loadData());
		if (this.stopped) return;
		this.addSettingTab(new BatchExportSettingTab(this.app, this));

		this.api = {
			exportFolder: (folderPath, options) => this.exportFolderHeadless(folderPath, options),
			inspect: (folderPath) => {
				const model = collectModel(this.app, this.requireFolder(folderPath), undefined);
				return { index: model.indexPath, notes: model.notes };
			},
		};

		this.addCommand({
			id: "export-folder-of-active-note",
			name: "Export folder of the active note to PDF",
			callback: () => {
				const file = this.app.workspace.getActiveFile();
				const folder = file?.parent;
				if (!folder || folder.isRoot()) {
					new Notice("Open a note in a subfolder. The vault root cannot be exported here.");
					return;
				}
				void this.openChecklist(folder);
			},
		});

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFolder) || file.isRoot()) return;
				menu.addItem((item) =>
					item
						.setTitle("Export folder to PDF…")
						.setIcon("file-output")
						.onClick(() => this.openChecklist(file)),
				);
			}),
		);
	}

	onunload(): void {
		this.stopped = true;
		this.lifetime.abort();
		this.active?.abort();
		this.progress?.close();
		this.checklist?.close();
		this.summary?.close();
	}

	async saveSettings(): Promise<void> {
		if (!this.settings.rememberTicks) this.settings.folderState = {};
		const snapshot = mergeSettings(this.settings);
		const next = this.saving.then(() => this.saveData(snapshot));
		this.saving = next.catch((error: unknown) => console.error("[batch-export] Could not save preferences.", error));
		await next;
	}

	private requireFolder(folderPath: string): TFolder {
		const folder = this.app.vault.getFolderByPath(folderPath);
		if (!folder) throw new Error(`No such folder in the vault: ${folderPath}`);
		return folder;
	}

	// ---- interactive flow ------------------------------------------------

	private async openChecklist(folder: TFolder): Promise<void> {
		if (this.stopped || this.checklist) return;
		if (this.active) {
			new Notice("An export is already running.");
			return;
		}
		const dir = await saveDirectory(this.settings.lastSaveDir, this.lifetime.signal, this.app.workspace.rootSplit.win);
		if (this.stopped || this.checklist || this.active) return;
		const saved = this.settings.rememberTicks ? this.settings.folderState[folder.path] : undefined;
		const model = collectModel(this.app, folder, saved?.indexPath);
		const modal = new SelectModal(this.app, {
			model,
			ticked: this.initialTicks(model, saved),
			savedOrder: saved?.order,
			appendix: new Set(saved?.appendix ?? []),
			outPath: path.join(dir, `${model.folderName}.pdf`),
			openAfter: this.settings.openAfterExport,
			tocDepth: saved?.tocDepth ?? this.settings.tocDepth,
			recollect: (indexPath) => collectModel(this.app, folder, indexPath),
			defaultTicks: (m) => new Set(defaultTicks(m)),
			browse: (current) => this.browse(current),
			onSubmit: (selection) => {
				this.checklist = null;
				void this.runFromSelection(folder, selection);
			},
			onCancel: () => { this.checklist = null; },
		});
		this.checklist = modal;
		modal.open();
	}

	private initialTicks(model: ExportModel, saved: { ticked: string[]; known: string[] } | undefined): Set<string> {
		if (!saved) return new Set(defaultTicks(model));
		const ticked = new Set(saved.ticked);
		const known = new Set(saved.known);
		const out = new Set<string>();
		for (const note of model.notes) {
			// A note the modal has never shown gets the default; anything seen
			// before keeps the user's choice.
			if (known.has(note.path) ? ticked.has(note.path) : note.inIndex) out.add(note.path);
		}
		return out;
	}

	private async browse(current: string): Promise<string | null> {
		try {
			const remote = require("@electron/remote") as { dialog: RemoteDialog };
			const result = await remote.dialog.showSaveDialog({
				defaultPath: current,
				filters: [{ name: "PDF", extensions: ["pdf"] }],
			});
			return result.canceled || !result.filePath ? null : result.filePath;
		} catch (error) {
			console.error("[batch-export] Save dialog unavailable.", error);
			new Notice("Could not open the save dialog. Type the output path instead.");
			return null;
		}
	}

	private async runFromSelection(folder: TFolder, selection: Selection): Promise<void> {
		if (this.stopped) return;
		if (this.active) {
			new Notice("An export is already running.");
			return;
		}
		// Acquire before awaiting settings or a second submit can start printing.
		const controller = this.active = new AbortController();
		try {
			const model = collectModel(this.app, folder, selection.indexPath);
			const request = this.buildRequest(model, selection.notes, selection.appendix, selection.outPath, selection.tocDepth);
			if (this.settings.rememberTicks) {
				const defaultOrder = model.notes.map((n) => n.path);
				const customOrder = isSameOrder(selection.order, defaultOrder) ? undefined : selection.order;
				this.settings.folderState[folder.path] = {
					ticked: selection.notes,
					known: defaultOrder,
					appendix: selection.appendix,
					indexPath: selection.indexPath,
					...(customOrder ? { order: customOrder } : {}),
					tocDepth: selection.tocDepth,
				};
			}
			this.settings.lastSaveDir = path.dirname(selection.outPath);
			await this.saveSettings();
			if (controller.signal.aborted) return;

			this.progress = new Progress(`Exporting ${folder.name}`, controller);
			const result = await runExport(this.app, this.settings, request, this.progress);
			if (this.stopped) return;
			this.summary?.close();
			this.summary = new SummaryModal(this.app, result, (p) => void this.openFile(p), () => { this.summary = null; });
			this.summary.open();
			if (selection.openAfter) void this.openFile(result.outPath);
		} catch (error) {
			if (this.stopped) return;
			if (error instanceof CancelledError) {
				new Notice("Export canceled.");
			} else {
				console.error("[batch-export] Export failed.", error);
				new Notice(`Export failed: ${exportFailure(error)}`, 10000);
			}
		} finally {
			this.progress?.close();
			this.progress = null;
			this.active = null;
		}
	}

	// ---- headless flow ---------------------------------------------------

	private async exportFolderHeadless(folderPath: string, options: ExportFolderOptions): Promise<ExportResult> {
		if (this.stopped) throw new CancelledError();
		if (this.active) throw new Error("An export is already running.");
		const folder = this.requireFolder(folderPath);
		const model = collectModel(this.app, folder, options.index);
		const notes = options.ticked === undefined || options.ticked === "default" ? defaultTicks(model) : options.ticked;
		const controller = this.active = new AbortController();
		try {
			return await runExport(
				this.app,
				this.settings,
				this.buildRequest(model, notes, options.appendix ?? [], options.out, options.tocDepth ?? this.settings.tocDepth),
				{ signal: controller.signal, set: () => undefined },
			);
		} finally {
			this.active = null;
		}
	}

	// ---- shared ----------------------------------------------------------

	private buildRequest(model: ExportModel, notes: string[], appendix: string[], outPath: string, tocDepth: number): ExportRequest {
		if (!validOutput(outPath)) throw new Error("Choose an absolute PDF output path with a file name.");
		if (!notes.length) throw new Error("Select at least one note to export.");
		if (!Number.isInteger(tocDepth) || tocDepth < 0 || tocDepth > 6) throw new Error("Invalid contents depth.");
		const resolve = (paths: string[]): { file: TFile; title: string }[] =>
			paths.map((p) => {
				const file = this.app.vault.getFileByPath(p);
				if (!file || file.extension !== "md") throw new Error(`Note not found: ${p}`);
				return { file, title: model.titles.get(p) ?? file.basename };
			});
		// Keep the caller's order: the checklist (or an API caller) decides how
		// the notes are sequenced in the PDF.
		return {
			title: model.folderName,
			notes: resolve(notes),
			appendix: resolve(appendix),
			outPath,
			tocDepth,
		};
	}

	private async openFile(target: string): Promise<void> {
		if (this.stopped) return;
		try {
			const electron = require("electron") as { shell?: ElectronShell };
			if (!electron.shell) throw new Error("The system PDF viewer is unavailable.");
			const message = await electron.shell.openPath(target);
			if (message) throw new Error(message);
		} catch (error) {
			console.error("[batch-export] Could not open the PDF.", error);
			if (!this.stopped) new Notice(`Could not open the PDF. It was saved to ${target}`);
		}
	}
}
