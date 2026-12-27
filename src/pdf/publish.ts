import { constants } from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";

/** Leave the print intact if the corrected PDF cannot be written in full. */
export async function appendScratchUpdate(original: string, update: Uint8Array): Promise<void> {
	const staged = original + ".fixed";
	// Use copy-on-write where the scratch filesystem supports it.
	await fsp.copyFile(original, staged, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
	await fsp.appendFile(staged, update);
	await fsp.rename(staged, original);
}

/** Publish only a complete, corrected file, using a same-filesystem rename. */
export async function publishPdf(source: string, destination: string, check: () => void): Promise<void> {
	const directory = await fsp.mkdtemp(path.join(path.dirname(destination), ".batch-export-"));
	const staged = path.join(directory, "output.pdf");
	try {
		await fsp.copyFile(source, staged);
		check();
		await fsp.rename(staged, destination);
	} finally {
		await fsp.rm(directory, { recursive: true, force: true }).catch(() => undefined);
	}
}
