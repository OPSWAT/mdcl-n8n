// eslint-disable-next-line @n8n/community-nodes/no-restricted-imports
import path from 'node:path';
import {
	IExecuteFunctions,
	INodeExecutionData,
	INode,
	IBinaryData,
	IDataObject,
	IHttpRequestOptions,
} from 'n8n-workflow';

/**
 * Input items are frozen so any operation that writes to an input item (its `json` or `binary`)
 * throws under strict mode: "never mutate upstream content" is asserted by every test for free.
 */
function deepFreeze<T>(value: T): T {
	if (
		value !== null &&
		typeof value === 'object' &&
		!Buffer.isBuffer(value) &&
		!Object.isFrozen(value)
	) {
		Object.freeze(value);
		Object.values(value as object).forEach(deepFreeze);
	}
	return value;
}

export function createMockExecuteContext(
	nodeParameters: IDataObject = {},
	inputData: INodeExecutionData[] = [{ json: {} }],
	credentials: IDataObject = {
		apiKey: 'dummy-api-key-123',
	},
	nodeConfig: Partial<INode> = {},
): IExecuteFunctions {
	deepFreeze(inputData);

	return {
		getNodeParameter: jest.fn(
			(parameterName: string, _itemIndex: number = 0, fallbackValue?: unknown) => {
				void _itemIndex;
				const value = nodeParameters[parameterName];
				return value !== undefined ? value : fallbackValue;
			},
		),

		getCredentials: jest.fn(async (_credentialType: string) => {
			void _credentialType;
			return credentials;
		}),

		getInputData: jest.fn(() => {
			return inputData;
		}),

		getNode: jest.fn(() => {
			return {
				id: 'mock-node-id',
				name: 'MetaDefender Cloud',
				type: 'n8n-nodes-metadefender-cloud.metaDefenderCloud',
				typeVersion: 1,
				position: [0, 0],
				parameters: nodeParameters,
				...nodeConfig,
			} as INode;
		}),

		helpers: {
			httpRequest: jest.fn(async (options: IDataObject) => {
				const url = new URL(options.url as string);
				if (options.qs) {
					Object.entries(options.qs as Record<string, unknown>).forEach(([key, value]) => {
						url.searchParams.append(key, String(value));
					});
				}

				const fetchOptions: RequestInit = {
					method: (options.method as string) || 'GET',
					headers: (options.headers as Record<string, string>) || {},
				};

				if (options.body) {
					if (typeof options.body === 'string' || Buffer.isBuffer(options.body)) {
						fetchOptions.body = options.body as unknown as RequestInit['body'];
					} else if (options.body.constructor && options.body.constructor.name === 'FormData') {
						fetchOptions.body = options.body as unknown as RequestInit['body'];
					} else {
						fetchOptions.body = JSON.stringify(options.body);
					}
				}

				const response = await fetch(url.toString(), fetchOptions);

				if (!response.ok) {
					const responseText = await response.text();
					const responseHeaders = Object.fromEntries(response.headers.entries());
					const rateLimitResetIn = response.headers.get('X-RateLimit-Reset-In');

					if (rateLimitResetIn !== null) {
						responseHeaders['X-RateLimit-Reset-In'] = rateLimitResetIn;
					}

					const error = new Error(
						`MetaDefender API Error: ${response.status} ${response.statusText}`,
					) as Error & {
						httpCode: number;
						statusCode: number;
						response: {
							body: unknown;
							headers: Record<string, string>;
							status: number;
							statusCode: number;
						};
					};

					let responseBody: unknown = responseText;
					if (response.headers.get('content-type')?.includes('application/json')) {
						responseBody = JSON.parse(responseText);
					}

					error.httpCode = response.status;
					error.statusCode = response.status;
					error.response = {
						body: responseBody,
						headers: responseHeaders,
						status: response.status,
						statusCode: response.status,
					};

					throw error;
				}

				if (options.encoding === 'arraybuffer') {
					return Buffer.from(await response.arrayBuffer());
				}

				if (options.json !== false) {
					return response.json();
				}
				return response.text();
			}),

			httpRequestWithAuthentication: jest.fn(async function (
				this: IExecuteFunctions,
				credentialType: string,
				options: IDataObject,
			) {
				const creds = await this.getCredentials(credentialType);
				const headers = { ...(options.headers as Record<string, string>) };

				if (creds && creds.apiKey) {
					headers.apikey = creds.apiKey as string;
				}

				// eslint-disable-next-line @n8n/community-nodes/no-http-request-with-manual-auth
				return this.helpers.httpRequest({
					...options,
					headers,
				} as unknown as IHttpRequestOptions);
			}),

			requestWithAuthentication: jest.fn(async function (
				this: IExecuteFunctions,
				credentialType: string,
				options: IDataObject,
			) {
				const creds = await this.getCredentials(credentialType);
				const headers = { ...(options.headers as Record<string, string>) };

				if (creds && creds.apiKey) {
					headers['apikey'] = creds.apiKey as string;
				}

				// eslint-disable-next-line @n8n/community-nodes/no-http-request-with-manual-auth
				return this.helpers.httpRequest({
					...options,
					headers,
				} as unknown as IHttpRequestOptions);
			}),

			prepareBinaryData: jest.fn(
				async (binaryData: Buffer | string, filePath?: string, mimeType?: string) => {
					const base64Data = Buffer.isBuffer(binaryData)
						? binaryData.toString('base64')
						: Buffer.from(binaryData).toString('base64');

					return {
						data: base64Data,
						mimeType: mimeType || 'application/octet-stream',
						fileExtension: filePath ? path.extname(filePath).slice(1) || 'bin' : 'bin',
						fileName: filePath || 'mock-file.bin',
					} as IBinaryData;
				},
			),

			assertBinaryData: jest.fn((itemIndex: number, propertyName: string) => {
				const item = inputData[itemIndex];
				const binaryData = item?.binary?.[propertyName];
				if (!binaryData) {
					throw new Error(`No binary data found for item ${itemIndex} property ${propertyName}`);
				}
				return binaryData;
			}),

			getBinaryDataBuffer: jest.fn(async (itemIndex: number, propertyName: string) => {
				const item = inputData[itemIndex];
				const binaryData = item?.binary?.[propertyName];
				if (!binaryData) {
					throw new Error(`No binary data found for item ${itemIndex} property ${propertyName}`);
				}
				return Buffer.from(binaryData.data, 'base64');
			}),

			returnJsonArray: jest.fn((items: IDataObject | IDataObject[]) => {
				if (!Array.isArray(items)) {
					return [{ json: items }];
				}
				return items.map((item) => ({ json: item }));
			}),
		} as unknown as IExecuteFunctions['helpers'],

		continueOnFail: jest.fn(() => false),
	} as unknown as IExecuteFunctions;
}
