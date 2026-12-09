import type { IDataObject, INodeExecutionData } from 'n8n-workflow';
import { MetaDefenderCloud } from '../nodes/MetaDefenderCloud/MetaDefenderCloud.node';
import { mdcApiRequest } from '../utils/transport';
import apiKeyPersonal from './fixtures/apikey-personal.json';
import cdrCompleteFixture from './fixtures/cdr-complete.json';
import cdrInProgressFixture from './fixtures/cdr-in-progress.json';
import cdrSubmitFixture from './fixtures/cdr-submit.json';
import convertedFixture from './fixtures/converted.json';
import { createMockExecuteContext } from './helpers/mockExecuteFunctions';

jest.mock('../utils/transport', () => ({
	mdcApiRequest: jest.fn(),
}));

const mdcApiRequestMock = mdcApiRequest as jest.MockedFunction<typeof mdcApiRequest>;
const DATA_ID = cdrSubmitFixture.data_id;
const ORIGINAL = Buffer.from('original file content');
const SANITIZED = Buffer.from('sanitized file content');

/** A report where the workflow ran Deep CDR and it produced no copy. */
function cdrFailedReport(result: 'Allowed' | 'Blocked') {
	return {
		...cdrCompleteFixture,
		sanitized: { result, progress_percentage: 100 },
		process_info: {
			...cdrCompleteFixture.process_info,
			result,
			post_processing: {
				...cdrCompleteFixture.process_info.post_processing,
				actions_ran: '',
				actions_failed: 'Sanitized',
				converted_to: '',
				sanitization_details: { failure_category: 'Unsupported file type', details: [] },
			},
		},
	};
}

function createInputData(json: IDataObject = { id: 7 }): INodeExecutionData[] {
	return [
		{
			json,
			binary: {
				data: {
					data: ORIGINAL.toString('base64'),
					mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
					fileName: 'invoice.docx',
					fileExtension: 'docx',
				},
			},
		},
	];
}

function createContext(params: IDataObject = {}, inputData = createInputData()) {
	return createMockExecuteContext(
		{
			resource: 'file',

			binaryPropertyName: 'data',
			workflow: 'wf-office-sanitize',
			simplify: true,
			outputMode: 'single',
			...params,
		},
		inputData,
	);
}

/** Every run reads the upload limit once (GET /apikey/) before the first upload. */
function mockUploadLimit() {
	mdcApiRequestMock.mockResolvedValueOnce(apiKeyPersonal);
}

const httpRequestMock = (ctx: ReturnType<typeof createContext>) =>
	ctx.helpers.httpRequest as unknown as jest.Mock;

describe('Scan File with a Deep CDR workflow', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	it('uploads with the selected workflow and replaces the input binary with the sanitized copy', async () => {
		const ctx = createContext();
		mockUploadLimit();
		mdcApiRequestMock
			.mockResolvedValueOnce(cdrSubmitFixture)
			.mockResolvedValueOnce(cdrCompleteFixture)
			.mockResolvedValueOnce(convertedFixture);
		httpRequestMock(ctx).mockResolvedValueOnce(SANITIZED);

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(mdcApiRequestMock).toHaveBeenCalledTimes(4);
		expect(mdcApiRequestMock).toHaveBeenNthCalledWith(1, { method: 'GET', endpoint: '/apikey/' });
		expect(mdcApiRequestMock).toHaveBeenNthCalledWith(
			2,
			{
				method: 'POST',
				endpoint: '/file',
				body: ORIGINAL,
				headers: {
					rule: 'wf-office-sanitize',
					filename: 'invoice.docx',
					'Content-Type': 'application/octet-stream',
				},
				responseFormat: 'json',
			},
			0,
		);
		expect(mdcApiRequestMock).toHaveBeenNthCalledWith(
			3,
			{ method: 'GET', endpoint: `/file/${DATA_ID}` },
			0,
		);
		expect(mdcApiRequestMock).toHaveBeenNthCalledWith(
			4,
			{ method: 'GET', endpoint: `/file/converted/${DATA_ID}` },
			0,
		);
		expect(httpRequestMock(ctx)).toHaveBeenCalledWith({
			method: 'GET',
			url: convertedFixture.sanitizedFilePath,
			encoding: 'arraybuffer',
			json: false,
		});

		expect(result).toHaveLength(1);
		const [item] = result[0];
		expect(item.pairedItem).toEqual({ item: 0 });
		expect(item.json.id).toBe(7);
		expect(item.json.metadefender).toMatchObject({
			dataId: DATA_ID,
			// A sanitize-only workflow scans nothing; the workflow allowed the file, so it is clean.
			verdict: 'clean',
			status: 'completed',
			result: 'Allowed',
			blockedReason: null,
			sanitized: {
				fileName: 'invoice.pdf',
				convertedTo: 'pdf',
				actionsRan: 'Sanitized',
				description: 'File is sanitized successfully and its structure is validated.',
			},
		});
		expect((item.json.metadefender as IDataObject).raw).toBeUndefined();
		expect(item.binary).toEqual({
			data: {
				data: SANITIZED.toString('base64'),
				mimeType: 'application/octet-stream',
				fileExtension: 'pdf',
				fileName: 'invoice.pdf',
			},
		});
	});

	it('keeps the original when an output field is configured', async () => {
		const inputData = createInputData();
		const ctx = createContext({ outputBinaryProperty: 'sanitized', simplify: false }, inputData);
		mockUploadLimit();
		mdcApiRequestMock
			.mockResolvedValueOnce(cdrSubmitFixture)
			.mockResolvedValueOnce(cdrCompleteFixture)
			.mockResolvedValueOnce(convertedFixture);
		httpRequestMock(ctx).mockResolvedValueOnce(SANITIZED);

		const result = await new MetaDefenderCloud().execute.call(ctx);

		const [item] = result[0];
		expect(item.binary?.data).toEqual(inputData[0].binary?.data);
		expect(item.binary?.sanitized.fileName).toBe('invoice.pdf');
		expect((item.json.metadefender as IDataObject).raw).toEqual(cdrCompleteFixture);
	});

	it('keeps polling until Deep CDR completes', async () => {
		jest.useFakeTimers();
		jest.setSystemTime(0);

		const ctx = createContext();
		mockUploadLimit();
		mdcApiRequestMock
			.mockResolvedValueOnce(cdrSubmitFixture)
			.mockResolvedValueOnce(cdrInProgressFixture)
			.mockResolvedValueOnce(cdrCompleteFixture)
			.mockResolvedValueOnce(convertedFixture);
		httpRequestMock(ctx).mockResolvedValueOnce(SANITIZED);

		const executePromise = new MetaDefenderCloud().execute.call(ctx);
		await jest.advanceTimersByTimeAsync(2000);
		const result = await executePromise;

		expect(mdcApiRequestMock).toHaveBeenCalledTimes(5);
		expect(result[0][0].binary?.data.fileName).toBe('invoice.pdf');
	});

	it('outputs the scan and keeps the original file when the workflow did not run Deep CDR', async () => {
		const inputData = createInputData();
		const ctx = createContext({ workflow: 'multiscan' }, inputData);
		const { sanitized: _omitted, ...withoutCdr } = cdrCompleteFixture;
		void _omitted;
		mockUploadLimit();
		mdcApiRequestMock.mockResolvedValueOnce(cdrSubmitFixture).mockResolvedValueOnce(withoutCdr);

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(mdcApiRequestMock).toHaveBeenCalledTimes(3);
		expect(httpRequestMock(ctx)).not.toHaveBeenCalled();
		const [item] = result[0];
		expect(item.binary).toEqual(inputData[0].binary);
		expect(item.json.metadefender).toMatchObject({ dataId: DATA_ID, verdict: 'clean' });
		expect((item.json.metadefender as IDataObject).sanitized).toBeUndefined();
	});

	it("throws with MD Cloud's reason when Deep CDR produced no copy for a file it did not block", async () => {
		const ctx = createContext();
		mockUploadLimit();
		mdcApiRequestMock
			.mockResolvedValueOnce(cdrSubmitFixture)
			.mockResolvedValueOnce(cdrFailedReport('Allowed'));

		await expect(new MetaDefenderCloud().execute.call(ctx)).rejects.toThrow(
			'Deep CDR could not sanitize "invoice.docx": Unsupported file type',
		);
		expect(mdcApiRequestMock).toHaveBeenCalledTimes(3);
		expect(httpRequestMock(ctx)).not.toHaveBeenCalled();
	});

	it('routes a blocked file to Blocked even when Deep CDR produced no copy', async () => {
		const inputData = createInputData();
		const ctx = createContext({ outputMode: 'split' }, inputData);
		mockUploadLimit();
		mdcApiRequestMock
			.mockResolvedValueOnce(cdrSubmitFixture)
			.mockResolvedValueOnce(cdrFailedReport('Blocked'));

		const result = await new MetaDefenderCloud().execute.call(ctx);

		expect(result[0]).toHaveLength(0);
		expect(result[1]).toHaveLength(1);
		expect(result[1][0].json.metadefender).toMatchObject({ verdict: 'blocked' });
		expect(result[1][0].binary).toEqual(inputData[0].binary);
		expect(httpRequestMock(ctx)).not.toHaveBeenCalled();
	});

	it('throws when the sanitized copy has expired', async () => {
		const ctx = createContext();
		mockUploadLimit();
		mdcApiRequestMock
			.mockResolvedValueOnce(cdrSubmitFixture)
			.mockResolvedValueOnce(cdrCompleteFixture)
			.mockResolvedValueOnce({ ...convertedFixture, file_expired: true });

		await expect(new MetaDefenderCloud().execute.call(ctx)).rejects.toThrow(
			'The sanitized copy of "invoice.docx" has expired',
		);
		expect(httpRequestMock(ctx)).not.toHaveBeenCalled();
	});

	it('throws a timeout error with the data ID when polling does not complete', async () => {
		jest.useFakeTimers();
		jest.setSystemTime(0);

		const ctx = createContext();
		mockUploadLimit();
		mdcApiRequestMock
			.mockResolvedValueOnce(cdrSubmitFixture)
			.mockResolvedValue(cdrInProgressFixture);

		const executePromise = new MetaDefenderCloud().execute.call(ctx);
		const expectation = expect(executePromise).rejects.toThrow(
			`Request timed out for data ID: ${DATA_ID}. You can retry later using this data ID.`,
		);
		await jest.advanceTimersByTimeAsync(5 * 60 * 1000);

		await expectation;
		expect(httpRequestMock(ctx)).not.toHaveBeenCalled();
	});

	it('surfaces submit errors from the shared HTTP helper', async () => {
		const ctx = createContext();
		mockUploadLimit();
		mdcApiRequestMock.mockRejectedValueOnce(new Error('413: File too large'));

		await expect(new MetaDefenderCloud().execute.call(ctx)).rejects.toThrow('413: File too large');
		expect(mdcApiRequestMock).toHaveBeenCalledTimes(2);
		expect(httpRequestMock(ctx)).not.toHaveBeenCalled();
	});
});
