import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { browser, expect } from '@wdio/globals';
import { after, before, describe, it } from 'mocha';

interface WithExportApi {
	plugins: {
		plugins: Record<
			string,
			{ api: { exportFolder(folder: string, options: { out: string; ticked: string[]; tocDepth: number }): Promise<{ pages: number }> } }
		>;
	};
}

describe('Folder to PDF E2E', function () {
	it('loads the batch-export plugin and exposes inspect API', async function () {
		const inspection = await browser.executeObsidian(({ app }) => {
			const plugins = (app as unknown as {
				plugins: {
					enabledPlugins: Set<string>;
					plugins: Record<string, { api?: { inspect: (folder: string) => { notes: { path: string }[] } } }>;
				};
			}).plugins;
			return {
				enabled: plugins.enabledPlugins.has('batch-export'),
				notes: plugins.plugins['batch-export']?.api?.inspect('Chapter1').notes.map((n) => n.path) ?? [],
			};
		});
		expect(inspection.enabled).toBe(true);
		expect(inspection.notes.sort()).toEqual(['Chapter1/Intro.md', 'Chapter1/Math.md']);
	});

	it('opens the export checklist modal for an active folder note', async function () {
		await browser.executeObsidian(async ({ app }) => {
			const file = app.vault.getFileByPath('Chapter1/Intro.md');
			if (!file) throw new Error('Missing Chapter1/Intro.md');
			const leaf = app.workspace.getLeaf(false);
			await leaf.openFile(file);
			app.workspace.setActiveLeaf(leaf, { focus: true });
		});

		await browser.executeObsidianCommand('batch-export:export-folder-of-active-note');

		await browser.waitUntil(
			async () => browser.execute(() => Boolean(document.querySelector('.modal-container .modal'))),
			{ timeout: 10000, timeoutMsg: 'Expected batch-export checklist modal to open' },
		);

		const modalText = await browser.execute(() => document.querySelector('.modal-container .modal')?.textContent ?? '');
		expect(modalText).toContain('Intro');
		const checklist = await browser.execute(() => {
			const label = document.querySelector<HTMLLabelElement>('.be-list label.be-title');
			const checked = (label?.control as HTMLInputElement | null)?.checked;
			label?.click();
			const cb = document.querySelector<HTMLInputElement>('.be-list input[type=checkbox]');
			const focus = document.activeElement === cb;
			document.querySelector<HTMLButtonElement>('.be-list button.be-chevron')?.click();
			return {
				focus,
				toggled: cb?.checked !== checked,
				expanded: document.activeElement?.getAttribute('aria-expanded'),
			};
		});
		expect(checklist).toEqual({ focus: true, toggled: true, expanded: 'true' });

		await browser.execute(() => {
			const closeBtn = document.querySelector<HTMLElement>('.modal-container .modal-close-button');
			closeBtn?.click();
		});
	});

	describe('exports', function () {
		this.timeout(180 * 1000);
		let dir: string;

		before(async function () {
			dir = mkdtempSync(path.join(tmpdir(), 'folder-to-pdf-e2e-'));
			await browser.setTimeout({ script: 150 * 1000 });
		});

		after(function () {
			if (dir) rmSync(dir, { recursive: true, force: true });
		});

		describe('a folded callout below inline code in triple backticks', function () {
			let contentDisplays: string[];
			let out: string;

			before(async function () {
				out = path.join(dir, 'callouts.pdf');
				// The container is removed after the export, so keep a reference to it.
				contentDisplays = await browser.executeObsidian(async ({ app }, target) => {
					const printed: HTMLElement[] = [];
					const observer = new MutationObserver((records) => {
						for (const record of records) {
							for (const node of Array.from(record.addedNodes)) {
								if (node instanceof HTMLElement && node.matches('.batch-export-print')) printed.push(node);
							}
						}
					});
					observer.observe(document.body, { childList: true });
					try {
						await (app as unknown as WithExportApi).plugins.plugins['batch-export'].api.exportFolder('Callouts', {
							out: target,
							ticked: ['Callouts/Fold.md'],
							tocDepth: 0,
						});
					} finally {
						observer.disconnect();
					}
					return printed.flatMap((wrap) =>
						Array.from(wrap.querySelectorAll<HTMLElement>('.callout-content')).map((el) => el.style.display),
					);
				}, out);
			});

			it('prints the callout body in the PDF', async function () {
				const text = await browser.executeObsidian(async ({ obsidian }, base64) => {
					const pdfjs = (await obsidian.loadPdfJs()) as {
						getDocument(src: { data: Uint8Array }): {
							promise: Promise<{
								numPages: number;
								getPage(n: number): Promise<{ getTextContent(): Promise<{ items: { str?: string }[] }> }>;
								destroy(): Promise<void>;
							}>;
						};
					};
					const doc = await pdfjs.getDocument({ data: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)) }).promise;
					let found = '';
					for (let n = 1; n <= doc.numPages; n++) {
						const content = await (await doc.getPage(n)).getTextContent();
						found += content.items.map((item) => item.str ?? '').join('');
					}
					await doc.destroy();
					return found.replace(/\s+/g, '');
				}, readFileSync(out).toString('base64'));
				// Plain text first: it shows that reading the PDF works at all.
				expect(text).toContain('KUMQUAT');
				expect(text).toContain('MARMALADE');
			});

			// Obsidian folds a callout with an inline `display: none` on its content.
			// Its print CSS overrides that, so the PDF alone does not show a fold.
			it('renders the callout open in the print container', function () {
				expect(contentDisplays).toEqual(['']);
			});
		});

		it('cleans up after a failed setup and can export again', async function () {
			const blocker = path.join(dir, 'file');
			writeFileSync(blocker, '');
			const failed = await browser.executeObsidian(async ({ app }, target) => {
				let code: string | null = null;
				try {
					await (app as unknown as WithExportApi).plugins.plugins['batch-export'].api.exportFolder('Chapter1', {
						out: target,
						ticked: ['Chapter1/Intro.md'],
						tocDepth: 0,
					});
				} catch (error) {
					code = (error as { code?: string }).code ?? String(error);
				}
				return { code, containers: document.querySelectorAll('.batch-export-print').length };
			}, path.join(blocker, 'sub', 'out.pdf'));
			// A file system error; the exact code depends on the platform.
			expect(failed.code).toMatch(/^E[A-Z]+$/);
			expect(failed.containers).toBe(0);

			const out = path.join(dir, 'normal.pdf');
			const normal = await browser.executeObsidian(async ({ app }, target) => {
				const result = await (app as unknown as WithExportApi).plugins.plugins['batch-export'].api.exportFolder('Chapter1', {
					out: target,
					ticked: ['Chapter1/Intro.md', 'Chapter1/Math.md'],
					tocDepth: 1,
				});
				return { pages: result.pages, containers: document.querySelectorAll('.batch-export-print').length };
			}, out);
			expect(normal.pages).toBeGreaterThan(0);
			expect(normal.containers).toBe(0);
			expect(existsSync(out)).toBe(true);
			expect(existsSync(`${out}.part`)).toBe(false);
		});
	});
});
