import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { MetaDefenderCloud } from '../nodes/MetaDefenderCloud/MetaDefenderCloud.node';
import { mdcApiRequest } from '../utils/transport';

jest.mock('../utils/transport', () => ({
	mdcApiRequest: jest.fn(),
}));

function createExampleExecuteContext(
	items: INodeExecutionData[],
	continueOnFail: boolean,
): IExecuteFunctions {
	return {
		getInputData: jest.fn(() => items),
		getNodeParameter: jest.fn(() => 'test-value'),
		continueOnFail: jest.fn(() => continueOnFail),
		getNode: jest.fn(() => ({
			id: 'mock-node-id',
			name: 'MetaDefenderCloud',
			type: 'n8n-nodes-metadefender-cloud.metaDefenderCloud',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		})),
	} as unknown as IExecuteFunctions;
}

describe('MetaDefenderCloud Node execution', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it('does not mutate input items when continueOnFail is enabled', async () => {
		const items: INodeExecutionData[] = [{ json: { id: 1 } }, { json: { id: 2 } }];
		const ctx = createExampleExecuteContext(items, true);
		const mdcApiRequestMock = mdcApiRequest as jest.MockedFunction<typeof mdcApiRequest>;

		mdcApiRequestMock.mockRejectedValueOnce(new Error('request failed'));
		mdcApiRequestMock.mockResolvedValueOnce({ ok: true });

		const node = new MetaDefenderCloud();
		const result = await node.execute.call(ctx);

		expect(items).toEqual([{ json: { id: 1 } }, { json: { id: 2 } }]);
		expect(result[0]).toHaveLength(2);
		expect(result[0][0].pairedItem).toEqual({ item: 0 });
		// The failed item keeps its json, carries the error for n8n's Error output, and is
		// recognisable by expressions through the metadefender object.
		expect(result[0][0].json).toEqual({
			id: 1,
			metadefender: {
				verdict: 'unknown',
				status: 'error',
				error: 'request failed',
				dataId: null,
				reportUrl: null,
			},
		});
		expect(result[0][0].error).toBeDefined();
		expect(result[0][1].pairedItem).toEqual({ item: 1 });
		expect(result[0][1].json).toEqual({ ok: true });
		expect(mdcApiRequestMock).toHaveBeenCalledTimes(2);
	});
});
