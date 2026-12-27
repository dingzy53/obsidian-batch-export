// The npm package only supplies types. Tests use this small host stand-in.
export function parseLinktext(text: string) {
	const index = text.indexOf("#");
	return index < 0 ? { path: text, subpath: "" } : { path: text.slice(0, index), subpath: text.slice(index) };
}

export function resolveSubpath() {
	return null;
}
