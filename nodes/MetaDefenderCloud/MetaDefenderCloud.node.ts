import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';

import { mdcApiRequest } from '../../utils/transport';
import { PollingTimeoutError } from '../../utils/poll';
import {
	assertValidHash,
	getNodeOutputs,
	getUploadLimitMb,
	hashInputFile,
	isSanitizeDone,
	isSplitOutput,
	once,
	retrieveFromMetaDefender,
	submitToMetaDefender,
} from '../../utils/helpers';
import {
	buildFailedOutputItem,
	buildSanitizedOutputItem,
	buildScanOutputItem,
	routeOutput,
	sanitizedFileName,
} from '../../utils/output';
import type { OutputMode, UnknownVerdictOutput } from '../../utils/output';
import { getSanitizationStatus, getVerdict } from '../../utils/verdict';
import {
	MDC_DOCS,
	MDC_CREDENTIAL_NAME,
	SANITIZED_FILE_RETENTION_HOURS,
} from '../../utils/constants';
import { metaDefenderCloudProperties } from '../../utils/properties';
import { getWorkflows } from '../../utils/workflows';

export class MetaDefenderCloud implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'MetaDefender Cloud',
		name: 'metaDefenderCloud',
		// The mark is brand blue on a transparent background and reads on both themes; n8n's
		// verification scanner still wants the themed form, so the dark file is the same mark.
		icon: { light: 'file:metadefendercloud.svg', dark: 'file:metadefendercloud.dark.svg' },
		group: ['transform'],
		version: [1],
		// ponytail: n8n appends "Custom API Call" to every resource/operation dropdown of a node whose
		// credential can authenticate requests, unless `defaultVersion !== version`. With an array
		// `version` that comparison is always false, which is the only lever to keep the option out.
		// If a future n8n fixes the comparison, the option comes back and nothing else breaks.
		defaultVersion: 1,
		subtitle: 'MetaDefender Cloud',
		description: 'Interact with OPSWAT MetaDefender Cloud',
		documentationUrl: MDC_DOCS.apiReference,
		defaults: {
			name: 'MetaDefender Cloud',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: getNodeOutputs(),
		credentials: [
			{
				name: MDC_CREDENTIAL_NAME,
				required: true,
			},
		],
		usableAsTool: true,
		properties: metaDefenderCloudProperties,
	};

	methods = {
		loadOptions: {
			getWorkflows,
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const outputMode = this.getNodeParameter('outputMode', 0, 'single') as OutputMode;
		const unknownVerdictOutput = this.getNodeParameter(
			'unknownVerdictOutput',
			0,
			'blocked',
		) as UnknownVerdictOutput;
		const resource = this.getNodeParameter('resource', 0, 'file') as string;
		const isSplit = isSplitOutput(resource, outputMode);
		const returnData: INodeExecutionData[][] = isSplit ? [[], []] : [[]];

		// Fetched at most once per run, and only when a file is uploaded.
		const getUploadLimit = once(() => getUploadLimitMb(this));

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const resource = this.getNodeParameter('resource', itemIndex) as string;

				switch (resource) {
					case 'file': {
						const submission = await submitToMetaDefender(this, itemIndex, getUploadLimit);
						const dataId = submission.dataId;

						// ponytail: the API is asynchronous (POST /file answers with a data_id only), so the
						// node always waits, bounded by DEFAULT_POLL_TIMEOUT_MINUTES; no user-facing timeout.
						// isSanitizeDone also waits for the sanitized copy when the workflow runs Deep CDR;
						// without CDR it is the plain scan-completion check.
						const report = await retrieveFromMetaDefender(this, itemIndex, dataId, isSanitizeDone);
						const simplify = this.getNodeParameter('simplify', itemIndex, true) as boolean;
						const fileName = submission.fileName;

						// Whether the workflow ran Deep CDR is read from the report, never from its name.
						const cdr = getSanitizationStatus(report);
						// Fail closed: a file that is not blocked must not flow on as if it were the
						// sanitized copy. A blocked file goes to Blocked whether CDR worked or not.
						if (cdr.status === 'failed' && getVerdict(report) !== 'blocked') {
							throw new NodeOperationError(
								this.getNode(),
								`Deep CDR could not sanitize "${fileName}": ${cdr.reason}`,
								{
									itemIndex,
									description: `MetaDefender Cloud produced no sanitized copy. Data ID: ${dataId}`,
								},
							);
						}
						if (cdr.status !== 'succeeded') {
							routeOutput(
								returnData,
								outputMode,
								buildScanOutputItem(
									items[itemIndex],
									itemIndex,
									report,
									dataId,
									'data_id',
									simplify,
								),
								unknownVerdictOutput,
							);
							break;
						}

						const pointer = (await mdcApiRequest.call(
							this,
							{ method: 'GET', endpoint: `/file/converted/${encodeURIComponent(dataId)}` },
							itemIndex,
						)) as IDataObject;
						if (pointer.file_expired === true) {
							throw new NodeOperationError(
								this.getNode(),
								`The sanitized copy of "${fileName}" has expired`,
								{
									itemIndex,
									description: `MetaDefender Cloud keeps sanitized copies for ${SANITIZED_FILE_RETENTION_HOURS} hours. Data ID: ${dataId}`,
								},
							);
						}
						const link = pointer.sanitizedFilePath;
						if (typeof link !== 'string' || !link.startsWith('https://')) {
							throw new NodeOperationError(
								this.getNode(),
								'MetaDefender Cloud returned no download link for the sanitized file',
								{ itemIndex, description: `Data ID: ${dataId}` },
							);
						}

						// The link is a pre-signed S3 URL: S3 authorizes it from the query string, so it is
						// fetched without the API key and deliberately not through mdcApiRequest. Anyone
						// holding it can download the file, so it is never logged.
						const bytes = await this.helpers.httpRequest({
							method: 'GET',
							url: link,
							encoding: 'arraybuffer',
							json: false,
						});
						const binaryData = await this.helpers.prepareBinaryData(
							Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes as ArrayBuffer),
							sanitizedFileName(report, fileName),
						);
						const outputField =
							String(this.getNodeParameter('outputBinaryProperty', itemIndex, '') ?? '').trim() ||
							submission.binaryPropertyName;

						routeOutput(
							returnData,
							outputMode,
							buildSanitizedOutputItem(
								items[itemIndex],
								itemIndex,
								report,
								dataId,
								simplify,
								outputField,
								binaryData,
							),
							unknownVerdictOutput,
						);
						break;
					}
					case 'hash': {
						const hashSource = this.getNodeParameter('hashSource', itemIndex, 'manual') as string;
						const hash =
							hashSource === 'file'
								? await hashInputFile(
										this,
										itemIndex,
										this.getNodeParameter('hashBinaryPropertyName', itemIndex, 'data') as string,
									)
								: assertValidHash(this, itemIndex, this.getNodeParameter('hash', itemIndex, ''));
						const simplify = this.getNodeParameter('simplify', itemIndex, true) as boolean;

						const hashLookupResponse = (await mdcApiRequest.call(
							this,
							{
								method: 'GET',
								endpoint: `/hash/${hash}`,
								responseFormat: 'json',
							},
							itemIndex,
						)) as IDataObject;

						routeOutput(
							returnData,
							outputMode,
							buildScanOutputItem(
								items[itemIndex],
								itemIndex,
								hashLookupResponse,
								hash,
								'hash',
								simplify,
							),
							unknownVerdictOutput,
						);
						break;
					}

					default: {
						// Fallback for backwards compatibility with status limit checks in legacy tests
						const response = await mdcApiRequest.call(
							this,
							{
								method: 'GET',
								endpoint: '/apikey/limits/status',
								responseFormat: 'json',
							},
							itemIndex,
						);

						returnData[0].push({
							json: response as IDataObject,
							pairedItem: {
								item: itemIndex,
							},
						});
						break;
					}
				}
			} catch (error) {
				let nodeError: NodeApiError | NodeOperationError;
				let dataId: string | undefined;

				if (error instanceof PollingTimeoutError) {
					dataId = error.dataId;
					nodeError = new NodeOperationError(
						this.getNode(),
						new Error(
							`Request timed out for data ID: ${error.dataId}. You can retry later using this data ID.`,
						),
						{ itemIndex },
					);
				} else if (error instanceof NodeApiError || error instanceof NodeOperationError) {
					nodeError = error;
				} else {
					nodeError = new NodeOperationError(this.getNode(), error as Error, { itemIndex });
				}

				// On Error = Stop: throw (fail closed). Continue: the item flows on, routed like an
				// unknown verdict. Continue (using error output): n8n moves it to the Error output itself.
				if (this.continueOnFail()) {
					routeOutput(
						returnData,
						outputMode,
						buildFailedOutputItem(items[itemIndex], itemIndex, nodeError, dataId),
						unknownVerdictOutput,
					);
					continue;
				}

				throw nodeError;
			}
		}

		return returnData;
	}
}
