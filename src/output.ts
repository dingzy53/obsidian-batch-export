import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import { bounded } from "./cancel";

/** Reject a synced directory from a different OS, including drive-relative Windows paths. */
export function nativeAbsolute(value: string, paths = path): boolean {
	if (!value || value.includes("\0") || !paths.isAbsolute(value)) return false;
	return paths.sep !== "\\" || /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value);
}

/** A synced preference can point to a missing drive or an offline network share. */
export async function saveDirectory(value: string, signal: AbortSignal, win: Window): Promise<string> {
	if (nativeAbsolute(value)) {
		const info = await bounded(() => stat(value), Date.now() + 750, signal, win).catch(() => null);
		if (info?.isDirectory()) return value;
	}
	return homedir();
}

export function validOutput(value: string): boolean {
	return nativeAbsolute(value) && path.extname(value).toLowerCase() === ".pdf"
		&& path.basename(value).slice(0, -4).trim().length > 0 && !value.endsWith(path.sep);
}

export function exportFailure(error: unknown): string {
	const detail = error instanceof Error ? error.message : String(error);
	const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
	if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
		return `Close the PDF in other apps or choose a writable destination. ${detail}`;
	}
	return detail;
}
