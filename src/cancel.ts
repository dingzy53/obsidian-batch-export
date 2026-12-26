export class CancelledError extends Error {
	constructor() {
		super("Export canceled");
	}
}
