/**
 * Makes an element below a dark `<body>` render with the light theme.
 *
 * A `.theme-light` class on the element is not enough. Obsidian's
 * `.theme-light` rule only sets the base palette, while most variables
 * (`--text-faint`, `--background-primary`, `--code-background`, …) are
 * declared on `body` as `var(...)` references. Those are resolved once at
 * `<body>` with the dark palette and inherited as finished values.
 *
 * Measure the light palette on an empty, temporary sibling with the same
 * classes. The live body keeps its theme, so theme observers stay quiet.
 */

function readCustomProperties(el: HTMLElement): Map<string, string> {
	const computed = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
	const out = new Map<string, string>();
	for (const name of Array.from(computed)) {
		if (name.startsWith("--")) out.set(name, computed.getPropertyValue(name).trim());
	}
	return out;
}

/** Variables whose light-theme value differs from the current (dark) one. */
export function lightThemeOverrides(body: HTMLElement): Map<string, string> {
	if (!body.classList.contains("theme-dark")) return new Map();

	const dark = readCustomProperties(body);
	let light: Map<string, string>;
	const probe = body.cloneNode(false) as HTMLElement;
	probe.removeAttribute("id");
	probe.hidden = true;
	probe.classList.replace("theme-dark", "theme-light");
	body.after(probe);
	try {
		light = readCustomProperties(probe);
	} finally {
		probe.remove();
	}

	const out = new Map<string, string>();
	for (const [name, value] of light) {
		if (dark.get(name) !== value) out.set(name, value);
	}
	for (const [name, value] of dark) {
		if (value && !light.get(name)) out.set(name, "initial");
	}
	return out;
}

/** Inline properties for the wrapper: light-theme variables plus `color-scheme`. */
export function lightScopeProps(body: HTMLElement): Record<string, string> {
	const props = Object.fromEntries(lightThemeOverrides(body));
	props["color-scheme"] = "light";
	return props;
}
