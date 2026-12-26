import { Notice } from "obsidian";

/** A sticky Notice with a status line and a Cancel button. */
export class Progress {
	private readonly notice: Notice;
	private readonly label: HTMLElement;
	readonly signal: AbortSignal;
	private closed = false;

	constructor(title: string, controller: AbortController) {
		this.signal = controller.signal;
		this.notice = new Notice("", 0);
		const el = this.notice.messageEl;
		el.createDiv({ cls: "be-progress-title", text: title });
		this.label = el.createDiv({ cls: "be-progress-label", attr: { role: "status" } });
		const cancel = el.createEl("button", { text: "Cancel", cls: "be-progress-cancel" });
		cancel.onclick = () => {
			controller.abort();
			cancel.disabled = true;
			this.set("Canceling…");
		};
	}

	set(text: string): void {
		if (!this.closed) this.label.setText(text);
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.notice.hide();
	}
}
