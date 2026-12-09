import nock from 'nock';
import type { IExecuteFunctions } from 'n8n-workflow';
import { mdcApiRequest } from '../utils/transport';
import error401Fixture from './fixtures/error-401.json';
import error413Fixture from './fixtures/error-413.json';
import error429Fixture from './fixtures/error-429.json';
import { createMockExecuteContext } from './helpers/mockExecuteFunctions';

jest.mock('../utils/constants', () => ({
	...jest.requireActual('../utils/constants'),
	RATE_LIMIT_MAX_RETRIES: 2,
	RATE_LIMIT_BASE_BACKOFF_MS: 1,
	RATE_LIMIT_MAX_WAIT_MS: 5,
}));

const API_BASE = 'https://api.metadefender.com/v4';

function createTransportContext(): IExecuteFunctions {
	return createMockExecuteContext({}, [{ json: {} }], {
		apiKey: 'dummy-api-key-123',
	});
}

describe('mdcApiRequest', () => {
	it('sends JSON request by default and normalizes URL', async () => {
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(200, { ok: true });

		const ctx = createTransportContext();

		const result = await mdcApiRequest.call(ctx, {
			method: 'GET',
			endpoint: 'hash/abc',
		});

		expect(result).toEqual({ ok: true });
		expect(ctx.getCredentials).toHaveBeenNthCalledWith(1, 'metaDefenderCloudApi', 0);
		expect(nock.isDone()).toBe(true);
	});

	it('passes itemIndex to getCredentials', async () => {
		nock(API_BASE).get('/hash/abc').matchHeader('apikey', 'dummy-api-key-123').reply(200, {
			ok: true,
		});

		const ctx = createTransportContext();

		await mdcApiRequest.call(
			ctx,
			{
				method: 'GET',
				endpoint: '/hash/abc',
			},
			3,
		);

		expect(ctx.getCredentials).toHaveBeenNthCalledWith(1, 'metaDefenderCloudApi', 3);
		expect(nock.isDone()).toBe(true);
	});

	it('forwards qs headers and body', async () => {
		nock(API_BASE)
			.post('/file', { ping: 'pong' })
			.query({ a: '1', q: 'test' })
			.matchHeader('apikey', 'dummy-api-key-123')
			.matchHeader('x-custom', '1')
			.reply(200, { uploaded: true });

		const ctx = createTransportContext();

		const result = await mdcApiRequest.call(ctx, {
			method: 'POST',
			endpoint: '/file',
			qs: { a: 1, q: 'test' },
			headers: { 'x-custom': '1' },
			body: { ping: 'pong' },
		});

		expect(result).toEqual({ uploaded: true });
		expect(nock.isDone()).toBe(true);
	});

	it('requests binary data when responseFormat is binary', async () => {
		nock(API_BASE)
			.get('/file/download/123')
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(200, Buffer.from('file-bytes'), {
				'content-type': 'application/octet-stream',
			});

		const ctx = createTransportContext();

		const result = await mdcApiRequest.call(ctx, {
			method: 'GET',
			endpoint: '/file/download/123',
			responseFormat: 'binary',
		});

		expect(Buffer.isBuffer(result)).toBe(true);
		expect((result as Buffer).toString()).toBe('file-bytes');
		expect(nock.isDone()).toBe(true);
	});

	it.each([
		[401, error401Fixture, '401: Invalid API key'],
		[403, { message: 'Forbidden' }, '403: Quota exceeded or forbidden'],
		[404, { message: 'Not found' }, '404: Endpoint/entity was not found'],
		[405, { message: 'Method not allowed' }, '405: CORS configuration missing'],
		[406, { message: 'Not acceptable' }, '406: Payload type is not accepted'],
		[408, { message: 'Request timeout' }, '408: The request was over 60 seconds'],
		[413, error413Fixture, '413: File too large'],
		[500, { message: 'Server error' }, '500: Internal Server Error'],
		[501, { message: 'Not implemented' }, '501: CORS method is not implemented'],
		[503, { message: 'Unavailable' }, '503: 3rd party service is not available'],
	])('maps %s status errors', async (status, responseBody, expectedMessage) => {
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(status, responseBody);

		const ctx = createTransportContext();

		await expect(
			mdcApiRequest.call(ctx, {
				method: 'GET',
				endpoint: '/hash/abc',
			}),
		).rejects.toThrow(expectedMessage);

		expect(nock.isDone()).toBe(true);
	});

	it('maps 429 with retry-after header', async () => {
		expect.assertions(5);
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.times(3)
			.reply(429, error429Fixture, { 'retry-after': '30' });

		const ctx = createTransportContext();

		try {
			await mdcApiRequest.call(
				ctx,
				{
					method: 'GET',
					endpoint: '/hash/abc',
				},
				2,
			);
		} catch (error) {
			const typedError = error as {
				context?: { itemIndex?: number };
				description?: string;
				httpCode?: string;
				message?: string;
			};

			expect(typedError.message).toContain(
				'429: Rate limit exceeded or too many requests per second',
			);
			expect(typedError.description).toContain('Retry after 30');
			expect(typedError.httpCode).toBe('429');
			expect(typedError.context?.itemIndex).toBe(2);
		}

		expect(nock.isDone()).toBe(true);
	});

	it('maps 429 with X-RateLimit-Reset-In header and numeric value', async () => {
		expect.assertions(3);
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.times(3)
			.reply(429, error429Fixture, { 'X-RateLimit-Reset-In': '12' });

		const ctx = createTransportContext();

		try {
			await mdcApiRequest.call(ctx, {
				method: 'GET',
				endpoint: '/hash/abc',
			});
		} catch (error) {
			const typedError = error as { description?: string; message?: string };
			expect(typedError.message).toContain(
				'429: Rate limit exceeded or too many requests per second',
			);
			expect(typedError.description).toContain('Retry after 12');
		}

		expect(nock.isDone()).toBe(true);
	});

	it('maps 429 with retry-after array header value', async () => {
		expect.assertions(2);
		const ctx = createTransportContext();
		const authHelperMock = ctx.helpers.httpRequestWithAuthentication as unknown as jest.Mock;

		authHelperMock.mockRejectedValue({
			httpCode: 429,
			response: {
				headers: {
					'retry-after': ['15'],
				},
			},
		});

		try {
			await mdcApiRequest.call(ctx, {
				method: 'GET',
				endpoint: '/hash/abc',
			});
		} catch (error) {
			const typedError = error as { description?: string; message?: string };
			expect(typedError.message).toContain(
				'429: Rate limit exceeded or too many requests per second',
			);
			expect(typedError.description).toContain('Retry after 15');
		}
	});

	it('maps 429 without retry-after header', async () => {
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.times(3)
			.reply(429, error429Fixture);

		const ctx = createTransportContext();

		await expect(
			mdcApiRequest.call(ctx, {
				method: 'GET',
				endpoint: '/hash/abc',
			}),
		).rejects.toThrow('429: Rate limit exceeded or too many requests per second');

		expect(nock.isDone()).toBe(true);
	});

	it('retries a 429 with backoff and succeeds once the limit clears', async () => {
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(429, error429Fixture, { 'X-RateLimit-Reset-In': '0' });
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(200, { ok: true });

		const ctx = createTransportContext();

		const result = await mdcApiRequest.call(ctx, {
			method: 'GET',
			endpoint: '/hash/abc',
		});

		expect(result).toEqual({ ok: true });
		expect(ctx.helpers.httpRequestWithAuthentication).toHaveBeenCalledTimes(2);
		expect(nock.isDone()).toBe(true);
	});

	it('gives up after the retry budget and maps the final 429', async () => {
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.times(3)
			.reply(429, error429Fixture);

		const ctx = createTransportContext();

		await expect(mdcApiRequest.call(ctx, { method: 'GET', endpoint: '/hash/abc' })).rejects.toThrow(
			'429: Rate limit exceeded',
		);
		expect(ctx.helpers.httpRequestWithAuthentication).toHaveBeenCalledTimes(3);
		expect(nock.isDone()).toBe(true);
	});

	it('falls back to generic error for unknown status', async () => {
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(418, { message: 'Teapot' });

		const ctx = createTransportContext();

		await expect(
			mdcApiRequest.call(ctx, {
				method: 'GET',
				endpoint: '/hash/abc',
			}),
		).rejects.toThrow('MetaDefender Cloud API request failed');

		expect(nock.isDone()).toBe(true);
	});

	it('keeps the cause when the request fails without an HTTP status', async () => {
		const ctx = createTransportContext();
		(ctx.getCredentials as jest.Mock).mockRejectedValueOnce(
			new Error('Node does not have any credentials set for "metaDefenderCloudApi"'),
		);

		await expect(mdcApiRequest.call(ctx, { method: 'GET', endpoint: '/apikey/' })).rejects.toThrow(
			'MetaDefender Cloud API request failed: Node does not have any credentials set for "metaDefenderCloudApi"',
		);
	});

	it('maps 502 status errors', async () => {
		nock(API_BASE)
			.get('/hash/abc')
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(502, { message: 'Some unknown error' });

		const ctx = createTransportContext();

		await expect(
			mdcApiRequest.call(ctx, {
				method: 'GET',
				endpoint: '/hash/abc',
			}),
		).rejects.toThrow('502: Bad Gateway');

		expect(nock.isDone()).toBe(true);
	});
});

describe('private processing', () => {
	const privateProcessingContext = (): IExecuteFunctions =>
		createMockExecuteContext({}, [{ json: {} }], {
			apiKey: 'dummy-api-key-123',
			privateProcessing: true,
		});

	const absent = (value: unknown) => value === undefined;

	it('sends privateprocessing on a file submission when the credential flag is on', async () => {
		nock(API_BASE)
			.post('/file')
			.matchHeader('apikey', 'dummy-api-key-123')
			.matchHeader('rule', 'multiscan')
			.matchHeader('privateprocessing', '1')
			.reply(200, { data_id: 'private-data-id' });

		const result = await mdcApiRequest.call(privateProcessingContext(), {
			method: 'POST',
			endpoint: '/file',
			headers: { rule: 'multiscan' },
		});

		expect(result).toEqual({ data_id: 'private-data-id' });
		expect(nock.isDone()).toBe(true);
	});

	it('omits the header entirely when the flag is off, never sending 0', async () => {
		nock(API_BASE)
			.post('/file')
			.matchHeader('privateprocessing', absent)
			.reply(200, { data_id: 'public-data-id' });

		await mdcApiRequest.call(createTransportContext(), { method: 'POST', endpoint: '/file' });

		expect(nock.isDone()).toBe(true);
	});

	it('does not send it on requests that upload no file', async () => {
		nock(API_BASE).post('/hash').matchHeader('privateprocessing', absent).reply(200, { data: [] });
		nock(API_BASE).get('/apikey/').matchHeader('privateprocessing', absent).reply(200, {});

		const ctx = privateProcessingContext();
		await mdcApiRequest.call(ctx, { method: 'POST', endpoint: '/hash', body: { hash: ['abc'] } });
		await mdcApiRequest.call(ctx, { method: 'GET', endpoint: '/apikey/' });

		expect(nock.isDone()).toBe(true);
	});
});
