import { poll } from '../utils/poll';

describe('poll', () => {
	beforeEach(() => {
		jest.useFakeTimers();
		jest.setSystemTime(0);
	});

	afterEach(() => {
		jest.useRealTimers();
		jest.clearAllMocks();
	});

	it('returns when complete on the first poll', async () => {
		const result = { status: 'done' };
		const fetch = jest.fn().mockResolvedValue(result);
		const isDone = jest.fn().mockReturnValue(true);

		await expect(poll(fetch, isDone, 'data-id-123')).resolves.toEqual(result);

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(isDone).toHaveBeenCalledTimes(1);
		expect(isDone).toHaveBeenCalledWith(result);
	});

	it('returns when complete after several polls', async () => {
		const completeResult = { status: 'done' };

		const fetch = jest
			.fn()
			.mockResolvedValueOnce({ status: 'processing' })
			.mockResolvedValueOnce({ status: 'processing' })
			.mockResolvedValueOnce(completeResult);

		const isDone = jest.fn((result: { status: string }) => result.status === 'done');

		const pollPromise = poll(fetch, isDone, 'data-id-123', {
			intervalMs: 1000,
			timeoutMinutes: 1,
		});

		await jest.advanceTimersByTimeAsync(1000);
		await jest.advanceTimersByTimeAsync(1000);

		await expect(pollPromise).resolves.toEqual(completeResult);

		expect(fetch).toHaveBeenCalledTimes(3);
		expect(isDone).toHaveBeenCalledTimes(3);
	});

	it('throws an error with the data ID when polling times out', async () => {
		const dataId = 'data-id-123';

		const fetch = jest.fn().mockResolvedValue({ status: 'processing' });
		const isDone = jest.fn().mockReturnValue(false);

		const pollPromise = poll(fetch, isDone, dataId, {
			intervalMs: 1000,
			timeoutMinutes: 1,
		});

		const expectation = expect(pollPromise).rejects.toThrow(
			`Polling timed out for data ID "${dataId}". You can retry retrieving the result using this data ID.`,
		);

		await jest.advanceTimersByTimeAsync(60 * 1000);

		await expectation;

		expect(fetch).toHaveBeenCalled();
		expect(isDone).toHaveBeenCalled();
	});
	it('throws when intervalMs is not positive', async () => {
		await expect(
			poll(jest.fn(), jest.fn(), 'data-id-123', {
				intervalMs: 0,
			}),
		).rejects.toThrow('Polling interval must be an integer greater than 0 milliseconds');
	});

	it('throws when timeoutMinutes is not positive', async () => {
		await expect(
			poll(jest.fn(), jest.fn(), 'data-id-123', {
				timeoutMinutes: 0,
			}),
		).rejects.toThrow('Polling timeout must be an integer greater than 0 minutes');
	});
});
