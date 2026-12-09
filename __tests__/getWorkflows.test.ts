import nock from 'nock';
import type { ILoadOptionsFunctions } from 'n8n-workflow';
import { MetaDefenderCloud } from '../nodes/MetaDefenderCloud/MetaDefenderCloud.node';
import { BUILT_IN_WORKFLOWS } from '../utils/constants';
import { createMockExecuteContext } from './helpers/mockExecuteFunctions';
import apiKeyOrganization from './fixtures/apikey-organization.json';
import apiKeyPersonal from './fixtures/apikey-personal.json';
import workflows from './fixtures/workflows.json';

const API_BASE = 'https://api.metadefender.com/v4';

const loadOptionsContext = () => createMockExecuteContext() as unknown as ILoadOptionsFunctions;

describe('getWorkflows loadOptions', () => {
	it('scopes the listing with organization_id for an organization key', async () => {
		nock(API_BASE)
			.get('/apikey/')
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(200, apiKeyOrganization);
		nock(API_BASE)
			.get('/workflow')
			.matchHeader('apikey', 'dummy-api-key-123')
			.matchHeader('organization_id', '4711')
			.reply(200, workflows);

		const node = new MetaDefenderCloud();
		const options = await node.methods.loadOptions.getWorkflows.call(loadOptionsContext());

		expect(options).toEqual([
			{ name: 'Office Sanitize', value: 'wf-office-sanitize' },
			{ name: 'Multiscan Only', value: 'wf-multiscan-only' },
			...BUILT_IN_WORKFLOWS.map((rule) => ({ name: rule, value: rule })),
		]);
		expect(nock.isDone()).toBe(true);
	});

	it('lists workflows without organization_id for a personal key', async () => {
		nock(API_BASE).get('/apikey/').reply(200, apiKeyPersonal);
		nock(API_BASE)
			.get('/workflow')
			.matchHeader('organization_id', (value) => value === undefined)
			.reply(200, { data: [] });

		const node = new MetaDefenderCloud();
		const options = await node.methods.loadOptions.getWorkflows.call(loadOptionsContext());

		expect(options).toEqual(BUILT_IN_WORKFLOWS.map((rule) => ({ name: rule, value: rule })));
		expect(nock.isDone()).toBe(true);
	});

	it('surfaces API errors instead of returning a silent empty list', async () => {
		nock(API_BASE)
			.get('/apikey/')
			.reply(401, { error: { code: 401001, messages: ['Bad key'] } });

		const node = new MetaDefenderCloud();
		await expect(node.methods.loadOptions.getWorkflows.call(loadOptionsContext())).rejects.toThrow(
			/401/,
		);
	});
});
