import { sleep } from 'n8n-workflow';

import {
	DEFAULT_POLL_INTERVAL_MS,
	DEFAULT_POLL_TIMEOUT_MINUTES,
	MIN_POLL_INTERVAL_MS,
	MIN_POLL_TIMEOUT_MINUTES,
} from './constants';

interface PollOptions {
	intervalMs?: number;
	timeoutMinutes?: number;
}

export async function poll<T>(
	fetch: () => Promise<T>,
	isDone: (result: T) => boolean,
	dataId: string,
	options: PollOptions = {},
): Promise<T> {
	const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
	const timeoutMinutes = options.timeoutMinutes ?? DEFAULT_POLL_TIMEOUT_MINUTES;
	validatePollOptions(intervalMs, timeoutMinutes);

	const timeoutMs = timeoutMinutes * 60 * 1000;

	const timeoutAt = Date.now() + timeoutMs;

	for (
		let remainingMs = timeoutAt - Date.now();
		remainingMs > 0;
		remainingMs = timeoutAt - Date.now()
	) {
		const result = await fetch();

		if (isDone(result)) {
			return result;
		}

		await sleep(Math.min(intervalMs, remainingMs));
	}

	throwPollingTimeoutError(dataId);
}

export function validatePollOptions(intervalMs: number, timeoutMinutes: number): void {
	if (!Number.isInteger(intervalMs) || intervalMs < MIN_POLL_INTERVAL_MS) {
		throw new Error('Polling interval must be an integer greater than 0 milliseconds');
	}

	if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < MIN_POLL_TIMEOUT_MINUTES) {
		throw new Error('Polling timeout must be an integer greater than 0 minutes');
	}
}

export class PollingTimeoutError extends Error {
	constructor(public dataId: string) {
		super(
			`Polling timed out for data ID "${dataId}". You can retry retrieving the result using this data ID.`,
		);
		this.name = 'PollingTimeoutError';
	}
}

export function throwPollingTimeoutError(dataId: string): never {
	throw new PollingTimeoutError(dataId);
}
