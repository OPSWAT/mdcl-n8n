// __tests__/exampleHashLookup.test.ts
//
// Example test — demonstrates the testing pattern for teammates.
// Uses the mock context + nock + fixture to verify the infrastructure.
// Copy this file as a starting point for any new operation test.

import nock from 'nock';
import { createMockExecuteContext } from './helpers/mockExecuteFunctions';
import hashFoundFixture from './fixtures/hash-found.json';
import hashNotFoundFixture from './fixtures/hash-not-found.json';
import error401Fixture from './fixtures/error-401.json';

const API_BASE = 'https://api.metadefender.com/v4';

describe('Hash Lookup (example test)', () => {
	const testHash = 'D6D876C7327482A6293FB5014393ACE99E14AA7E0638BBDA9FC602D35B8A72C9';

	it('should return scan results for a known hash', async () => {
		// 1. Intercept HTTP — nock returns the fixture instead of hitting the real API
		nock(API_BASE)
			.get(`/hash/${testHash}`)
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(200, hashFoundFixture);

		// 2. Create the mock n8n runtime context
		const ctx = createMockExecuteContext(
			{ resource: 'hash', operation: 'lookup', hash: testHash },
			[{ json: {} }],
			{ apiKey: 'dummy-api-key-123' },
		);

		// 3. Make the API call through the mock's httpRequest helper
		//    (In a real test, the node's execute() does this internally)
		const response = await ctx.helpers.httpRequest({
			method: 'GET',
			url: `${API_BASE}/hash/${testHash}`,
			headers: { apikey: 'dummy-api-key-123' },
			json: true,
		});

		// 4. Assert the response matches our fixture
		expect(response.scan_results.scan_all_result_a).toBe('Infected');
		expect(response.scan_results.total_detected_avs).toBe(23);
		expect(response.scan_results.total_avs).toBe(30);
		expect(response.file_info.sha256).toBe(testHash);

		// 5. Verify all expected HTTP calls were made
		expect(nock.isDone()).toBe(true);
	});

	it('should return error structure for unknown hash', async () => {
		nock(API_BASE)
			.get(`/hash/${testHash}`)
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(404, hashNotFoundFixture);

		const ctx = createMockExecuteContext();

		await expect(
			ctx.helpers.httpRequest({
				method: 'GET',
				url: `${API_BASE}/hash/${testHash}`,
				headers: { apikey: 'dummy-api-key-123' },
				json: true,
			}),
		).rejects.toThrow('404');

		expect(nock.isDone()).toBe(true);
	});

	it('should throw on 401 unauthorized', async () => {
		nock(API_BASE).get(`/hash/${testHash}`).reply(401, error401Fixture);

		const ctx = createMockExecuteContext({}, [{ json: {} }], { apiKey: 'invalid-key' });

		await expect(
			ctx.helpers.httpRequest({
				method: 'GET',
				url: `${API_BASE}/hash/${testHash}`,
				headers: { apikey: 'invalid-key' },
				json: true,
			}),
		).rejects.toThrow('401');

		expect(nock.isDone()).toBe(true);
	});
});
