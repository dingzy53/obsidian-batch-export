export class CancelledError extends Error {
	constructor() {
		super("Export canceled");
	}
}

export class DeadlineError extends Error {
	constructor() {
		super("The export step timed out.");
	}
}

/** Race an uninterruptible host call without leaving its timer or signal listener behind. */
export async function bounded<T>(start: () => Promise<T>, deadline: number, signal: AbortSignal, win: Window): Promise<T> {
	if (signal.aborted) throw new CancelledError();
	const ms = deadline - Date.now();
	if (ms <= 0) throw new DeadlineError();
	let timer = 0;
	let abort!: () => void;
	const interrupted = new Promise<never>((_resolve, reject) => {
		abort = () => reject(new CancelledError());
		signal.addEventListener("abort", abort, { once: true });
		timer = win.setTimeout(() => reject(new DeadlineError()), ms);
	});
	try {
		return await Promise.race([start(), interrupted]);
	} finally {
		win.clearTimeout(timer);
		signal.removeEventListener("abort", abort);
	}
}
