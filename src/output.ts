import * as path from "node:path";

/** Reject a synced directory from a different OS, including drive-relative Windows paths. */
export function nativeAbsolute(value: string, paths = path): boolean {
	if (!value || value.includes("\0") || !paths.isAbsolute(value)) return false;
	return paths.sep !== "\\" || /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value);
}

export function validOutput(value: string): boolean {
	return nativeAbsolute(value) && path.extname(value).toLowerCase() === ".pdf"
		&& path.basename(value).slice(0, -4).trim().length > 0 && !value.endsWith(path.sep);
}
