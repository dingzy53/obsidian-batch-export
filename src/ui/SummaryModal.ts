import { Modal } from "obsidian";
import type { App } from "obsidian";
import type { ExportResult } from "../exporter";

function count(n: number, noun: string): string {
	return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export class SummaryModal extends Modal {
	constructor(
		app: App,
		private readonly result: ExportResult,
		private readonly openFile: (path: string) => void,
		private readonly onDismiss: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const r = this.result;
		this.setTitle("Export finished");
		const { contentEl } = this;
		contentEl.createEl("p", {
			text: `${count(r.notes, "note")}${r.appendix ? ` + ${count(r.appendix, "appendix note")}` : ""}, ${count(r.pages, "page")}.`,
		});
		contentEl.createEl("p", { cls: "be-path", text: r.outPath });

		const issues: string[] = [];
		for (const e of r.tikzErrors) issues.push(`TikZ error in “${e.title}” (${e.count})`);
		if (r.embedsPending > 0) issues.push(`${count(r.embedsPending, "embed")} did not finish loading`);
		if (r.tikzPending > 0) issues.push(`${count(r.tikzPending, "diagram")} still compiling at the timeout`);
		if (r.timedOut) issues.push("Rendering timed out. Some content may be incomplete.");
		if (r.renderFailed) issues.push("A renderer, font or image failed to load. Check the PDF before sharing.");
		if (r.tikzApiMissing) issues.push("TikZ diagrams may use dark colors: update the tikz plugin to 1.2.0 or later");
		if (r.unalignedHeadings > 0) issues.push(`${count(r.unalignedHeadings, "source heading")} did not match a rendered heading`);
		if (r.unresolvedHeadings > 0) issues.push(`${count(r.unresolvedHeadings, "heading link")} redirected to the start of the note`);
		if (r.unresolvedBlocks > 0) issues.push(`${count(r.unresolvedBlocks, "block link")} redirected to the start of the note`);
		if (r.destsUnfixed) issues.push("Link targets could not be corrected. Links may land below their target");
		if (r.deadLinks > 0) issues.push(`${count(r.deadLinks, "link")} outside the export printed as plain text`);
		if (r.tocUnstable) issues.push("TOC page numbers did not settle after three passes");

		if (issues.length > 0) {
			const list = contentEl.createEl("ul");
			for (const issue of issues) list.createEl("li", { text: issue });
		}

		const buttons = contentEl.createDiv({ cls: "modal-button-container" });
		buttons.createEl("button", { text: "Open PDF", cls: "mod-cta" }).onclick = () => {
			this.openFile(r.outPath);
			this.close();
		};
		buttons.createEl("button", { text: "Close" }).onclick = () => this.close();
	}

	onClose(): void {
		this.contentEl.empty();
		this.onDismiss();
	}
}
