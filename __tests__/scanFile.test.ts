import { NodeOperationError } from 'n8n-workflow';
import type { IDataObject, INodeExecutionData } from 'n8n-workflow';
import { MetaDefenderCloud } from '../nodes/MetaDefenderCloud/MetaDefenderCloud.node';
import { mdcApiRequest } from '../utils/transport';
import { createMockExecuteContext } from './helpers/mockExecuteFunctions';

jest.mock('../utils/transport', () => ({
	mdcApiRequest: jest.fn(),
}));

const mdcApiRequestMock = mdcApiRequest as jest.MockedFunction<typeof mdcApiRequest>;
const API_KEY_INFO = { max_upload_file_size: 140 }; // MB, as MD Cloud reports it
const reportUrl = (dataId: string) =>
	`https://metadefender.com/results/file/${dataId}/regular/overview`;

function binaryItem(
	content: string,
	fileName = 'sample.txt',
	property = 'data',
	json: IDataObject = {},
): INodeExecutionData {
	return {
		json,
		binary: {
			[property]: {
				data: Buffer.from(content).toString('base64'),
				mimeType: 'text/plain',
				fileName,
				fileExtension: fileName.split('.').pop() ?? 'txt',
			},
		},
	};
}

const cleanResult = (dataId: string) => ({
	data_id: dataId,
	process_info: { progress_percentage: 100, result: 'Allowed' },
	scan_results: {
		scan_all_result_a: 'No Threat Detected',
		total_detected_avs: 0,
		total_avs: 15,
		scan_details: {
			AhnLab: {
				scan_result_i: 0,
				threat_found: '',
				scan_time: 5,
				def_time: '2026-05-11T02:18:18Z',
			},
		},
	},
	file_info: {
		file_type: 'text/plain',
		file_size: 4,
		sha256: 'sha256-mock',
		sha1: 'sha1-mock',
		md5: 'md5-mock',
		display_name: 'sample.txt',
	},
});

const blockedResult = (dataId: string) => ({
	data_id: dataId,
	process_info: { progress_percentage: 100, result: 'Blocked', blocked_reason: 'Infected' },
	scan_results: { scan_all_result_a: 'Infected', total_detected_avs: 3, total_avs: 15 },
});

/** Blocked by the workflow's policy, not by the engines: the decision must still win. */
const policyBlockedResult = (dataId: string) => ({
	data_id: dataId,
	process_info: {
		progress_percentage: 100,
		result: 'Blocked',
		blocked_reason: 'Filetype not allowed',
	},
	scan_results: { scan_all_result_a: 'No Threat Detected', total_detected_avs: 0, total_avs: 15 },
});

/** Finished, but MD Cloud reached no Allowed/Blocked decision. */
const undecidedResult = (dataId: string) => ({
	data_id: dataId,
	process_info: { progress_percentage: 100 },
	scan_results: { scan_all_result_a: 'Unscannable', scan_all_result_i: 3 },
});

const verdictsOf = (items: INodeExecutionData[]) =>
	items.map((item) => (item.json.metadefender as IDataObject).verdict);

const uploadParams = {
	resource: 'file',
	binaryPropertyName: 'data',
	workflow: 'multiscan,sanitize',
};

describe('File resource — upload', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it('checks the upload limit, uploads the binary file, and outputs the verdict on the original item', async () => {
		const fileBuffer = Buffer.from('test file content');
		const inputData = [binaryItem('test file content', 'sample.txt', 'data', { id: 7 })];
		const ctx = createMockExecuteContext(uploadParams, inputData);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'mock-data-id-123' })
			.mockResolvedValueOnce(cleanResult('mock-data-id-123'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(mdcApiRequestMock).toHaveBeenCalledTimes(3);
		expect(mdcApiRequestMock).toHaveBeenNthCalledWith(1, { method: 'GET', endpoint: '/apikey/' });
		expect(mdcApiRequestMock).toHaveBeenNthCalledWith(
			2,
			{
				method: 'POST',
				endpoint: '/file',
				body: fileBuffer,
				headers: {
					filename: 'sample.txt',
					'Content-Type': 'application/octet-stream',
					rule: 'multiscan,sanitize',
				},
				responseFormat: 'json',
			},
			0,
		);
		expect(mdcApiRequestMock).toHaveBeenNthCalledWith(
			3,
			{ method: 'GET', endpoint: '/file/mock-data-id-123' },
			0,
		);
		expect(result).toHaveLength(1);
		const [item] = result[0];
		expect(item.json.id).toBe(7);
		expect(item.json.metadefender).toMatchObject({
			dataId: 'mock-data-id-123',
			verdict: 'clean',
			status: 'completed',
			reportUrl: reportUrl('mock-data-id-123'),
		});
		expect(item.binary).toBe(inputData[0].binary);
		expect(item.pairedItem).toEqual({ item: 0 });
	});

	it('throws a clear error when the binary file is missing', async () => {
		const ctx = createMockExecuteContext(uploadParams, [{ json: {} }]);

		await expect(new MetaDefenderCloud().execute.call(ctx)).rejects.toThrow(
			'No binary file found on input item',
		);
		expect(mdcApiRequest).not.toHaveBeenCalled();
	});

	it('uploads from the first available binary property when none is configured', async () => {
		const { binaryPropertyName: _unused, ...params } = uploadParams;
		void _unused;
		const inputData = [binaryItem('custom binary property content', 'document.pdf', 'document')];
		const ctx = createMockExecuteContext(params, inputData);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'mock-document-data-id' })
			.mockResolvedValueOnce(cleanResult('mock-document-data-id'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(ctx.helpers.assertBinaryData).toHaveBeenCalledWith(0, 'document');
		expect(ctx.helpers.getBinaryDataBuffer).toHaveBeenCalledWith(0, 'document');
		expect(mdcApiRequestMock).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				headers: expect.objectContaining({ filename: 'document.pdf' }),
			}),
			0,
		);
		expect((result[0][0].json.metadefender as IDataObject).dataId).toBe('mock-document-data-id');
	});

	it('uses multiscan as the default workflow when none is selected', async () => {
		const ctx = createMockExecuteContext({ ...uploadParams, workflow: '' }, [
			binaryItem('default rules content', 'default.txt'),
		]);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'mock-default-data-id' })
			.mockResolvedValueOnce(cleanResult('mock-default-data-id'));

		await new MetaDefenderCloud().execute.call(ctx);

		expect(mdcApiRequestMock).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ headers: expect.objectContaining({ rule: 'multiscan' }) }),
			0,
		);
	});

	it('fetches the upload limit once per run for many items', async () => {
		const ctx = createMockExecuteContext(uploadParams, [
			binaryItem('one', 'one.txt'),
			binaryItem('two', 'two.txt'),
		]);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'id-one' })
			.mockResolvedValueOnce(cleanResult('id-one'))
			.mockResolvedValueOnce({ data_id: 'id-two' })
			.mockResolvedValueOnce(cleanResult('id-two'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(mdcApiRequestMock).toHaveBeenCalledTimes(5);
		expect(result[0]).toHaveLength(2);
		expect((result[0][1].json.metadefender as IDataObject).dataId).toBe('id-two');
	});

	it('rejects a file larger than the license upload limit before uploading', async () => {
		const ctx = createMockExecuteContext(uploadParams, [
			binaryItem('a'.repeat(1024 * 1024 + 1), 'big.bin'),
		]);

		mdcApiRequestMock.mockResolvedValueOnce({ max_upload_file_size: 1 });

		await expect(new MetaDefenderCloud().execute.call(ctx)).rejects.toThrow(
			'File "big.bin" is 1.00 MB (1048577 bytes); your MetaDefender Cloud license allows uploads up to 1 MB',
		);
		expect(mdcApiRequestMock).toHaveBeenCalledTimes(1);
	});

	it('uploads anyway when the API key info has no upload limit', async () => {
		const ctx = createMockExecuteContext(uploadParams, [binaryItem('content')]);

		mdcApiRequestMock
			.mockResolvedValueOnce({})
			.mockResolvedValueOnce({ data_id: 'no-limit-id' })
			.mockResolvedValueOnce(cleanResult('no-limit-id'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(mdcApiRequestMock).toHaveBeenCalledTimes(3);
		expect((result[0][0].json.metadefender as IDataObject).dataId).toBe('no-limit-id');
	});
});

describe('File resource — verdict', () => {
	const waitParams = { ...uploadParams, outputMode: 'single' };

	beforeEach(() => {
		jest.useFakeTimers();
		jest.clearAllMocks();
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	it('outputs the verdict fields and report link alongside the original item', async () => {
		const inputData = [binaryItem('test', 'sample.txt', 'data', { ticket: 42 })];
		const ctx = createMockExecuteContext(waitParams, inputData);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'mock-data-id' })
			.mockResolvedValueOnce(cleanResult('mock-data-id'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(mdcApiRequestMock).toHaveBeenCalledTimes(3);
		expect(result[0][0].json).toEqual({
			ticket: 42,
			metadefender: {
				dataId: 'mock-data-id',
				verdict: 'clean',
				status: 'completed',
				result: 'Allowed',
				blockedReason: null,
				scanAllResult: 'No Threat Detected',
				detectedEngines: 0,
				totalEngines: 15,
				engines: cleanResult('mock-data-id').scan_results.scan_details,
				fileInfo: {
					fileType: 'text/plain',
					fileSize: 4,
					sha256: 'sha256-mock',
					sha1: 'sha1-mock',
					md5: 'md5-mock',
					displayName: 'sample.txt',
				},
				reportUrl: reportUrl('mock-data-id'),
				privateProcessing: null,
			},
		});
		expect(result[0][0].binary).toBe(inputData[0].binary);
		expect(result[0][0].pairedItem).toEqual({ item: 0 });
	});

	it('reports private processing as MetaDefender Cloud applied it', async () => {
		const ctx = createMockExecuteContext(waitParams, [binaryItem('test')]);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'mock-data-id' })
			.mockResolvedValueOnce({ ...cleanResult('mock-data-id'), private_processing: 1 });

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect((result[0][0].json.metadefender as IDataObject).privateProcessing).toBe(true);
	});

	it('includes the full report under metadefender.raw when Simplify is off', async () => {
		const ctx = createMockExecuteContext({ ...waitParams, simplify: false }, [binaryItem('test')]);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'mock-data-id' })
			.mockResolvedValueOnce(cleanResult('mock-data-id'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect((result[0][0].json.metadefender as IDataObject).raw).toEqual(
			cleanResult('mock-data-id'),
		);
	});

	it('polls until the scan completes', async () => {
		const ctx = createMockExecuteContext(waitParams, [binaryItem('test')]);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'mock-data-id' })
			.mockResolvedValueOnce({ process_info: { progress_percentage: 0 } })
			.mockResolvedValueOnce(cleanResult('mock-data-id'));

		const executePromise = new MetaDefenderCloud().execute.call(ctx);
		await jest.advanceTimersByTimeAsync(2000);
		const result = await executePromise;

		expect(mdcApiRequestMock).toHaveBeenCalledTimes(4);
		expect((result[0][0].json.metadefender as IDataObject).status).toBe('completed');
	});

	it('fails with the data ID when the scan does not finish in time', async () => {
		const ctx = createMockExecuteContext(waitParams, [binaryItem('test')]);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'mock-data-id' })
			.mockResolvedValue({ process_info: { progress_percentage: 0 } });

		const executePromise = new MetaDefenderCloud().execute.call(ctx);
		const expectation = expect(executePromise).rejects.toThrow(
			'Request timed out for data ID: mock-data-id. You can retry later using this data ID.',
		);
		await jest.advanceTimersByTimeAsync(5 * 60 * 1000);
		await expectation;
	});

	it('keeps polling while the engines still report In Progress at 100%', async () => {
		const ctx = createMockExecuteContext(waitParams, [binaryItem('test')]);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'mock-data-id' })
			.mockResolvedValueOnce({
				process_info: { progress_percentage: 100 },
				scan_results: { scan_all_result_i: 255, scan_all_result_a: 'In Progress' },
			})
			.mockResolvedValueOnce(cleanResult('mock-data-id'));

		const executePromise = new MetaDefenderCloud().execute.call(ctx);
		await jest.advanceTimersByTimeAsync(2000);
		const result = await executePromise;

		expect(mdcApiRequestMock).toHaveBeenCalledTimes(4);
		expect((result[0][0].json.metadefender as IDataObject).verdict).toBe('clean');
	});

	it("follows the workflow's decision over the engine aggregate and reports the block reason", async () => {
		const ctx = createMockExecuteContext({ ...waitParams, outputMode: 'split' }, [
			binaryItem('macro', 'macro.docm'),
		]);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'id-policy' })
			.mockResolvedValueOnce(policyBlockedResult('id-policy'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(result[0]).toHaveLength(0);
		expect(result[1][0].json.metadefender).toMatchObject({
			verdict: 'blocked',
			result: 'Blocked',
			blockedReason: 'Filetype not allowed',
			scanAllResult: 'No Threat Detected',
		});
	});

	it('splits by verdict: clean to output 0, blocked and undecided to output 1 by default', async () => {
		const ctx = createMockExecuteContext({ ...waitParams, outputMode: 'split' }, [
			binaryItem('clean', 'clean.txt'),
			binaryItem('blocked', 'blocked.txt'),
			binaryItem('odd', 'odd.bin'),
		]);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'id-clean' })
			.mockResolvedValueOnce(cleanResult('id-clean'))
			.mockResolvedValueOnce({ data_id: 'id-blocked' })
			.mockResolvedValueOnce(blockedResult('id-blocked'))
			.mockResolvedValueOnce({ data_id: 'id-undecided' })
			.mockResolvedValueOnce(undecidedResult('id-undecided'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(verdictsOf(result[0])).toEqual(['clean']);
		expect(verdictsOf(result[1])).toEqual(['blocked', 'unknown']);
		expect(result[1][0].pairedItem).toEqual({ item: 1 });
		expect(result[1][1].pairedItem).toEqual({ item: 2 });
		expect((result[1][0].json.metadefender as IDataObject).blockedReason).toBe('Infected');
	});

	it('sends undecided items to the Clean output when Unknown Verdicts is set to fail open', async () => {
		const ctx = createMockExecuteContext(
			{ ...waitParams, outputMode: 'split', unknownVerdictOutput: 'clean' },
			[binaryItem('odd', 'odd.bin')],
		);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'id-undecided' })
			.mockResolvedValueOnce(undecidedResult('id-undecided'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(verdictsOf(result[0])).toEqual(['unknown']);
		expect(result[1]).toHaveLength(0);
	});

	it('continues on error with the original item, the error and an unknown verdict', async () => {
		const inputData = [
			binaryItem('ok', 'ok.txt', 'data', { id: 1 }),
			binaryItem('bad', 'bad.txt', 'data', { id: 2 }),
		];
		const ctx = createMockExecuteContext({ ...waitParams, outputMode: 'split' }, inputData);
		(ctx.continueOnFail as jest.Mock).mockReturnValue(true);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'id-ok' })
			.mockResolvedValueOnce(cleanResult('id-ok'))
			.mockRejectedValueOnce(new Error('500: Internal Server Error'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(verdictsOf(result[0])).toEqual(['clean']);
		const [failed] = result[1];
		expect(failed.json).toEqual({
			id: 2,
			metadefender: {
				verdict: 'unknown',
				status: 'error',
				error: '500: Internal Server Error',
				dataId: null,
				reportUrl: null,
			},
		});
		expect(failed.binary).toBe(inputData[1].binary);
		expect(failed.error).toBeInstanceOf(NodeOperationError);
		expect(failed.pairedItem).toEqual({ item: 1 });
		expect(inputData[1].json).toEqual({ id: 2 });
	});

	it('routes a failed item to the Clean output when the author chose fail open', async () => {
		const ctx = createMockExecuteContext(
			{ ...waitParams, outputMode: 'split', unknownVerdictOutput: 'clean' },
			[binaryItem('bad', 'bad.txt')],
		);
		(ctx.continueOnFail as jest.Mock).mockReturnValue(true);

		mdcApiRequestMock.mockResolvedValueOnce(API_KEY_INFO).mockRejectedValueOnce(new Error('boom'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(verdictsOf(result[0])).toEqual(['unknown']);
		expect(result[1]).toHaveLength(0);
	});

	it('continues on error after a timeout with the data ID and report link', async () => {
		const ctx = createMockExecuteContext(waitParams, [binaryItem('slow', 'slow.bin')]);
		(ctx.continueOnFail as jest.Mock).mockReturnValue(true);

		mdcApiRequestMock
			.mockResolvedValueOnce(API_KEY_INFO)
			.mockResolvedValueOnce({ data_id: 'id-slow' })
			.mockResolvedValue({ process_info: { progress_percentage: 0 } });

		const executePromise = new MetaDefenderCloud().execute.call(ctx);
		await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);
		const result = await executePromise;

		expect(result[0][0].json.metadefender).toEqual({
			verdict: 'unknown',
			status: 'error',
			error: 'Request timed out for data ID: id-slow. You can retry later using this data ID.',
			dataId: 'id-slow',
			reportUrl: reportUrl('id-slow'),
		});
		expect(result[0][0].error).toBeInstanceOf(NodeOperationError);
	});
});
