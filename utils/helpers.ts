import { createHash } from 'node:crypto';
import { NodeOperationError } from 'n8n-workflow';
import type { IDataObject, IExecuteFunctions, INodeTypeDescription } from 'n8n-workflow';

import { mdcApiRequest } from './transport';
import { poll } from './poll';
import { DEFAULT_WORKFLOW, SCAN_RESULT_IN_PROGRESS } from './constants';

/**
 * Scan completion: 100% progress and a decision. MD Cloud has been seen reporting 100% with
 * `scan_all_result_i` 255 (In Progress), which would read as a spurious `unknown` verdict.
 */
export function isScanResultDone(res: unknown): boolean {
	const result = res as {
		process_info?: { progress_percentage?: number };
		scan_results?: { scan_all_result_i?: number };
	};

	return (
		result.process_info?.progress_percentage === 100 &&
		result.scan_results?.scan_all_result_i !== SCAN_RESULT_IN_PROGRESS
	);
}

/** Deep CDR completion: the scan is done and so is the copy's own scan (`sanitized.progress_percentage`). */
export function isSanitizeDone(res: unknown): boolean {
	const progress = (res as { sanitized?: { progress_percentage?: unknown } }).sanitized
		?.progress_percentage;

	return isScanResultDone(res) && (progress === undefined || progress === 100);
}

/** Memoizes an async lookup so a run fetches it at most once, and only when first needed. */
export function once<T>(fetch: () => Promise<T>): () => Promise<T> {
	let pending: Promise<T> | undefined;

	return () => {
		if (pending === undefined) pending = fetch();
		return pending;
	};
}

export function assertValidHash(
	node: IExecuteFunctions,
	itemIndex: number,
	value: unknown,
): string {
	const hash = typeof value === 'string' ? value.trim() : '';

	if (!/^(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(hash)) {
		throw new NodeOperationError(
			node.getNode(),
			`Invalid hash format: ${hash || '(empty)'}. Provide a valid MD5, SHA1, or SHA256 hash.`,
			{
				itemIndex,
				description: 'MD5 must be 32 characters, SHA1 40 characters, and SHA256 64 characters.',
			},
		);
	}

	return hash;
}

/** SHA256 (hex) of the input item's binary field, for a hash lookup that uploads nothing. */
export async function hashInputFile(
	node: IExecuteFunctions,
	itemIndex: number,
	binaryPropertyName: string,
): Promise<string> {
	const name = binaryPropertyName.trim() || 'data';
	if (!node.getInputData()[itemIndex]?.binary?.[name]) {
		throw new NodeOperationError(
			node.getNode(),
			`No binary file found in field '${name}' on the input item`,
			{ itemIndex, description: 'Connect a node that provides binary data.' },
		);
	}
	const buffer = await node.helpers.getBinaryDataBuffer(itemIndex, name);
	return createHash('sha256').update(buffer).digest('hex');
}

export function getNodeOutputs(): INodeTypeDescription['outputs'] {
	return `={{ $parameter.outputMode === 'split'
		? [
				{ type: 'main', displayName: 'Clean' },
				{ type: 'main', displayName: 'Blocked' },
			]
		: ['main']
	}}`;
}

/** Must mirror the expression in getNodeOutputs(); routeOutput() in output.ts fills those outputs. */
export function isSplitOutput(resource: string, outputMode: string): boolean {
	return (resource === 'file' || resource === 'hash') && outputMode === 'split';
}

/** The key's per-license upload limit from GET /apikey/. MD Cloud reports it in MB; null when absent. */
export async function getUploadLimitMb(node: IExecuteFunctions): Promise<number | null> {
	const info = (await mdcApiRequest.call(node, { method: 'GET', endpoint: '/apikey/' })) as
		| IDataObject
		| undefined;
	const limit = Number(info?.max_upload_file_size);

	return Number.isFinite(limit) && limit > 0 ? limit : null;
}

const BYTES_PER_MB = 1024 * 1024;

function formatMegabytes(bytes: number): string {
	return (bytes / BYTES_PER_MB).toFixed(2);
}

export interface SubmissionIds {
	dataId: string;
	sha1?: string;
	sha256?: string;
	/** What was uploaded and how, for messages and for writing a result back over the input. */
	fileName: string;
	binaryPropertyName: string;
	rule: string;
}

export async function submitToMetaDefender(
	node: IExecuteFunctions,
	itemIndex: number,
	getUploadLimit: () => Promise<number | null> = async () => null,
): Promise<SubmissionIds> {
	const workflow = String(node.getNodeParameter('workflow', itemIndex, '') ?? '').trim();
	const items = node.getInputData();
	const availableBinaryProperties = Object.keys(items[itemIndex].binary ?? {});
	if (availableBinaryProperties.length === 0) {
		throw new NodeOperationError(node.getNode(), 'No binary file found on input item', {
			itemIndex,
			description: 'Connect a node that provides binary data.',
		});
	}

	let binaryDataName = availableBinaryProperties[0];
	try {
		const propName = node.getNodeParameter('binaryPropertyName', itemIndex, '') as string;
		if (propName) {
			binaryDataName = propName;
		}
	} catch {
		// ignore error if property is missing
	}

	const fileMetadata = node.helpers.assertBinaryData(itemIndex, binaryDataName);
	const fileName = fileMetadata.fileName ?? 'file';

	let body: Buffer;
	try {
		body = await node.helpers.getBinaryDataBuffer(itemIndex, binaryDataName);
	} catch (error) {
		throw new NodeOperationError(
			node.getNode(),
			`Could not load "${fileName}" into memory for upload`,
			{
				itemIndex,
				description: `n8n could not read the binary data (${(error as Error).message}). Large files need n8n's binary data mode set to filesystem or S3 (N8N_DEFAULT_BINARY_DATA_MODE).`,
			},
		);
	}

	const uploadLimitMb = await getUploadLimit();
	if (uploadLimitMb !== null && body.length > uploadLimitMb * BYTES_PER_MB) {
		throw new NodeOperationError(
			node.getNode(),
			`File "${fileName}" is ${formatMegabytes(body.length)} MB (${body.length} bytes); your MetaDefender Cloud license allows uploads up to ${uploadLimitMb} MB`,
			{
				itemIndex,
				description:
					'The file was not uploaded. Use a smaller file or a license with a higher upload limit.',
			},
		);
	}

	const rule = workflow || DEFAULT_WORKFLOW;
	const response = await mdcApiRequest.call(
		node,
		{
			method: 'POST',
			endpoint: '/file',
			body,
			headers: {
				rule,
				filename: fileName,
				'Content-Type': 'application/octet-stream',
			},
			responseFormat: 'json',
		},
		itemIndex,
	);
	const responseData = response as IDataObject;

	if (typeof responseData.data_id !== 'string') {
		throw new NodeOperationError(
			node.getNode(),
			'MetaDefender Cloud response did not include data_id',
			{ itemIndex },
		);
	}

	const ids: SubmissionIds = {
		dataId: responseData.data_id,
		fileName,
		binaryPropertyName: binaryDataName,
		rule,
	};
	if (typeof responseData.sha1 === 'string') ids.sha1 = responseData.sha1;
	if (typeof responseData.sha256 === 'string') ids.sha256 = responseData.sha256;

	return ids;
}

export async function retrieveFromMetaDefender(
	node: IExecuteFunctions,
	itemIndex: number,
	dataId: string,
	isDone: (result: unknown) => boolean = isScanResultDone,
): Promise<IDataObject> {
	const result = await poll(
		() =>
			mdcApiRequest.call(
				node,
				{ method: 'GET', endpoint: `/file/${encodeURIComponent(dataId)}` },
				itemIndex,
			),
		isDone,
		dataId,
	);

	return result as IDataObject;
}
