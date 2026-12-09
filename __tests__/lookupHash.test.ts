import { createHash } from 'node:crypto';
import type { IDataObject } from 'n8n-workflow';
import { MetaDefenderCloud } from '../nodes/MetaDefenderCloud/MetaDefenderCloud.node';
import { mdcApiRequest } from '../utils/transport';
import { createMockExecuteContext } from './helpers/mockExecuteFunctions';
import hashFoundFixture from './fixtures/hash-found.json';

jest.mock('../utils/transport', () => ({
	mdcApiRequest: jest.fn(),
}));

describe('Hash resource', () => {
	const md5Hash = '5237DCB1E6ECEF53C17472B3832AB465';
	const sha1Hash = '7B84A29B91E761A7A36196078E2896FEC884FD83';
	const sha256Hash = 'D6D876C7327482A6293FB5014393ACE99E14AA7E0638BBDA9FC602D35B8A72C9';

	beforeEach(() => {
		jest.clearAllMocks();
	});

	it.each([
		['MD5', md5Hash],
		['SHA1', sha1Hash],
	])('looks up a valid %s hash and outputs the verdict fields', async (_kind, hash) => {
		const ctx = createMockExecuteContext({
			resource: 'hash',

			hash,
			outputMode: 'single',
		});

		const mdcApiRequestMock = mdcApiRequest as jest.MockedFunction<typeof mdcApiRequest>;
		mdcApiRequestMock.mockResolvedValueOnce(hashFoundFixture);

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(mdcApiRequestMock).toHaveBeenCalledWith(
			{ method: 'GET', endpoint: `/hash/${hash}`, responseFormat: 'json' },
			0,
		);
		const metadefender = result[0][0].json.metadefender as IDataObject;
		expect(metadefender).toMatchObject({
			dataId: hashFoundFixture.data_id,
			verdict: 'blocked',
			status: 'completed',
			blockedReason: 'Infected',
			scanAllResult: 'Infected',
			detectedEngines: hashFoundFixture.scan_results.total_detected_avs,
			reportUrl: `https://metadefender.com/results/file/${hash}/hash/overview`,
		});
		expect(metadefender.engines).toEqual(hashFoundFixture.scan_results.scan_details);
		expect(metadefender).not.toHaveProperty('raw');
	});

	it('includes the raw response when Simplify is off', async () => {
		const ctx = createMockExecuteContext({
			resource: 'hash',

			hash: md5Hash,
			simplify: false,
		});

		(mdcApiRequest as jest.MockedFunction<typeof mdcApiRequest>).mockResolvedValueOnce(
			hashFoundFixture,
		);

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect((result[0][0].json.metadefender as IDataObject).raw).toEqual(hashFoundFixture);
	});

	it('looks up a valid SHA256 hash and routes a blocked verdict to the second output', async () => {
		const ctx = createMockExecuteContext({
			resource: 'hash',

			hash: sha256Hash,
			outputMode: 'split',
		});

		const mdcApiRequestMock = mdcApiRequest as jest.MockedFunction<typeof mdcApiRequest>;
		mdcApiRequestMock.mockResolvedValueOnce(hashFoundFixture);

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(mdcApiRequestMock).toHaveBeenCalledWith(
			{ method: 'GET', endpoint: `/hash/${sha256Hash}`, responseFormat: 'json' },
			0,
		);
		expect(result[0]).toHaveLength(0);
		expect(result[1]).toHaveLength(1);
	});

	it('rejects malformed hash input before calling the API', async () => {
		const ctx = createMockExecuteContext({
			resource: 'hash',

			hash: 'not-a-valid-hash',
		});

		await expect(new MetaDefenderCloud().execute.call(ctx)).rejects.toThrow('Invalid hash format');
		expect(mdcApiRequest).not.toHaveBeenCalled();
	});

	it('surfaces a clear error when the hash is not found', async () => {
		const ctx = createMockExecuteContext({
			resource: 'hash',

			hash: sha256Hash,
		});

		(mdcApiRequest as jest.MockedFunction<typeof mdcApiRequest>).mockRejectedValueOnce(
			new Error('404: Endpoint/entity was not found'),
		);

		await expect(new MetaDefenderCloud().execute.call(ctx)).rejects.toThrow(
			'404: Endpoint/entity was not found',
		);
	});
	describe('Hash Source: Hash of Input File', () => {
		const content = 'test file content';
		// sha256 of `content`
		const contentSha256 = createHash('sha256').update(content).digest('hex');
		const fileItem = (property = 'data') => ({
			json: { name: 'sample.txt' },
			binary: {
				[property]: {
					data: Buffer.from(content).toString('base64'),
					mimeType: 'text/plain',
					fileName: 'sample.txt',
					fileExtension: 'txt',
				},
			},
		});

		it('looks up the SHA256 of the input file and keeps the original item untouched', async () => {
			const inputData = [fileItem()];
			const ctx = createMockExecuteContext(
				{ resource: 'hash', hashSource: 'file', hashBinaryPropertyName: 'data' },
				inputData,
			);
			const mdcApiRequestMock = mdcApiRequest as jest.MockedFunction<typeof mdcApiRequest>;
			mdcApiRequestMock.mockResolvedValueOnce(hashFoundFixture);

			const result = await new MetaDefenderCloud().execute.call(ctx);

			expect(mdcApiRequestMock).toHaveBeenCalledWith(
				{ method: 'GET', endpoint: `/hash/${contentSha256}`, responseFormat: 'json' },
				0,
			);
			expect(result[0][0].json).toMatchObject({ name: 'sample.txt' });
			expect(result[0][0].binary).toBe(inputData[0].binary);
		});

		it('reads the file from the configured binary field', async () => {
			const ctx = createMockExecuteContext(
				{ resource: 'hash', hashSource: 'file', hashBinaryPropertyName: 'attachment' },
				[fileItem('attachment')],
			);
			const mdcApiRequestMock = mdcApiRequest as jest.MockedFunction<typeof mdcApiRequest>;
			mdcApiRequestMock.mockResolvedValueOnce(hashFoundFixture);

			await new MetaDefenderCloud().execute.call(ctx);

			expect(mdcApiRequestMock).toHaveBeenCalledWith(
				expect.objectContaining({ endpoint: `/hash/${contentSha256}` }),
				0,
			);
		});

		it('fails clearly when the input item has no such binary field', async () => {
			const ctx = createMockExecuteContext(
				{ resource: 'hash', hashSource: 'file', hashBinaryPropertyName: 'data' },
				[{ json: {} }],
			);

			await expect(new MetaDefenderCloud().execute.call(ctx)).rejects.toThrow(
				"No binary file found in field 'data'",
			);
			expect(mdcApiRequest).not.toHaveBeenCalled();
		});
	});
});
