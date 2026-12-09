import {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

import { MDC_CREDENTIAL_NAME, MDC_BASE_URL, MDC_DOCS } from '../utils/constants';
export class MetaDefenderCloudApi implements ICredentialType {
	name = MDC_CREDENTIAL_NAME;
	displayName = 'MetaDefender Cloud API';
	icon = 'file:logo.svg' as const;
	documentationUrl = MDC_DOCS.apiReference;
	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			default: '',
			typeOptions: { password: true },
			required: true,
		},
		{
			displayName: 'Private Processing',
			name: 'privateProcessing',
			type: 'boolean',
			default: false,
			description:
				'Whether to ask MetaDefender Cloud not to retain submitted files or share their results. Applies to every file this credential submits. Requires a license that includes private processing.',
		},
	];
	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				apikey: '={{$credentials.apiKey}}',
			},
		},
	};
	test: ICredentialTestRequest = {
		request: {
			baseURL: MDC_BASE_URL,
			url: '/apikey/',
			method: 'GET',
		},
		rules: [
			{
				type: 'responseCode',
				properties: {
					value: 401,
					message: 'Invalid MetaDefender Cloud API key.',
				},
			},
			{
				type: 'responseCode',
				properties: {
					value: 403,
					message:
						"This MetaDefender Cloud API key is not allowed to use this API. Check the key's license and quota.",
				},
			},
		],
	};
}
