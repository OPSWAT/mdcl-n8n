import type {
	IBinaryData,
	IDataObject,
	INodeExecutionData,
	NodeApiError,
	NodeOperationError,
} from 'n8n-workflow';

import { MDC_REPORT_URL } from './constants';
import { isScanResultDone } from './helpers';
import { getVerdict } from './verdict';

export type ReportKind = 'data_id' | 'hash';
export type OutputMode = 'single' | 'split';
/** Where split mode sends items without a clean/blocked decision: fail closed or fail open. */
export type UnknownVerdictOutput = 'blocked' | 'clean';

export function buildReportUrl(id: string, kind: ReportKind): string {
	return MDC_REPORT_URL.replace('{id}', encodeURIComponent(id)).replace(
		'{kind}',
		kind === 'hash' ? 'hash' : 'regular',
	);
}

/** The original item passes through untouched; the node only adds a `metadefender` object. */
function passThrough(
	item: INodeExecutionData,
	itemIndex: number,
	metadefender: IDataObject,
): INodeExecutionData {
	const output: INodeExecutionData = {
		json: { ...item.json, metadefender },
		pairedItem: { item: itemIndex },
	};
	if (item.binary) output.binary = item.binary;
	return output;
}

export function buildScanOutputItem(
	item: INodeExecutionData,
	itemIndex: number,
	result: IDataObject,
	id: string,
	kind: ReportKind,
	simplify: boolean,
): INodeExecutionData {
	const scanResults = (result.scan_results ?? {}) as IDataObject;
	const processInfo = (result.process_info ?? {}) as IDataObject;
	const fileInfo = (result.file_info ?? {}) as IDataObject;

	const metadefender: IDataObject = {
		dataId: typeof result.data_id === 'string' ? result.data_id : kind === 'data_id' ? id : null,
		verdict: getVerdict(result),
		status: isScanResultDone(result) ? 'completed' : 'in_progress',
		result: processInfo.result ?? null,
		// MD Cloud's own reason for a block (Infected, Password Protected Document, Filetype not
		// allowed, ...), verbatim, so a Switch node can branch on it.
		blockedReason:
			typeof processInfo.blocked_reason === 'string' && processInfo.blocked_reason.trim() !== ''
				? processInfo.blocked_reason.trim()
				: null,
		scanAllResult: scanResults.scan_all_result_a ?? null,
		detectedEngines: scanResults.total_detected_avs ?? null,
		totalEngines: scanResults.total_avs ?? null,
		// MD Cloud's per-engine breakdown, verbatim: no engine result is re-interpreted node-side.
		engines: scanResults.scan_details ?? {},
		fileInfo: {
			fileType: fileInfo.file_type ?? null,
			fileSize: fileInfo.file_size ?? null,
			sha256: fileInfo.sha256 ?? null,
			sha1: fileInfo.sha1 ?? null,
			md5: fileInfo.md5 ?? null,
			displayName: fileInfo.display_name ?? null,
		},
		reportUrl: buildReportUrl(id, kind),
		// MD Cloud echoes back whether private processing was applied; a key without the entitlement can
		// have the header ignored, so this reports what happened rather than what was requested.
		privateProcessing:
			typeof result.private_processing === 'number' ? result.private_processing === 1 : null,
	};
	if (!simplify) metadefender.raw = result;

	return passThrough(item, itemIndex, metadefender);
}

/**
 * Split mode: `clean` → output 0 (Clean), `blocked` → output 1 (Blocked), anything undecided
 * (`unknown`: in-progress reports, failed items when the node continues on error) → the output the
 * author chose, fail closed by default. Single mode keeps everything on output 0.
 */
export function routeOutput(
	returnData: INodeExecutionData[][],
	outputMode: OutputMode,
	outputItem: INodeExecutionData,
	unknownVerdictOutput: UnknownVerdictOutput = 'blocked',
): void {
	if (outputMode !== 'split' || returnData.length < 2) {
		returnData[0].push(outputItem);
		return;
	}

	const verdict = (outputItem.json.metadefender as IDataObject | undefined)?.verdict;
	const undecidedIndex = unknownVerdictOutput === 'clean' ? 0 : 1;
	const outputIndex = verdict === 'clean' ? 0 : verdict === 'blocked' ? 1 : undecidedIndex;
	returnData[outputIndex].push(outputItem);
}

/**
 * A failed item when the node continues on error: the original item untouched, `error` set so n8n
 * moves it to its own Error output when the author asked for one, and a `metadefender` object so an
 * IF/Switch node can tell it from scanned items (`verdict: 'unknown'`, `status: 'error'`). The data
 * ID is known only when the scan was submitted and then timed out.
 */
export function buildFailedOutputItem(
	item: INodeExecutionData,
	itemIndex: number,
	error: NodeApiError | NodeOperationError,
	dataId?: string,
): INodeExecutionData {
	const output = passThrough(item, itemIndex, {
		verdict: 'unknown',
		status: 'error',
		error: error.message,
		dataId: dataId ?? null,
		reportUrl: dataId ? buildReportUrl(dataId, 'data_id') : null,
	});
	output.error = error;

	return output;
}

function postProcessingOf(report: IDataObject): IDataObject {
	const processInfo = (report.process_info ?? {}) as IDataObject;

	return (processInfo.post_processing ?? {}) as IDataObject;
}

/** Deep CDR output: the same `metadefender` object as a scan, plus the copy's details and bytes. */
export function buildSanitizedOutputItem(
	item: INodeExecutionData,
	itemIndex: number,
	report: IDataObject,
	dataId: string,
	simplify: boolean,
	binaryField: string,
	binaryData: IBinaryData,
): INodeExecutionData {
	const output = buildScanOutputItem(item, itemIndex, report, dataId, 'data_id', simplify);
	const postProcessing = postProcessingOf(report);
	const details = (postProcessing.sanitization_details ?? {}) as IDataObject;

	(output.json.metadefender as IDataObject).sanitized = {
		fileName: binaryData.fileName ?? null,
		convertedTo: postProcessing.converted_to ?? null,
		actionsRan: postProcessing.actions_ran ?? null,
		description: details.description ?? null,
	};
	output.binary = { ...item.binary, [binaryField]: binaryData };

	return output;
}

/** The placeholder MD Cloud reports when it does not know the file name. */
const UNKNOWN_FILENAME = 'Unknown Filename';

/**
 * MD Cloud's own name for the copy (`post_processing.converted_destination`, the accurate one when
 * Deep CDR converts the type), else the original name with the extension CDR converted to. No prefix:
 * the copy replaces the original.
 */
export function sanitizedFileName(report: IDataObject, originalFileName: string): string {
	const postProcessing = postProcessingOf(report);
	const destination = postProcessing.converted_destination;
	if (
		typeof destination === 'string' &&
		destination.trim() !== '' &&
		destination.trim() !== UNKNOWN_FILENAME
	) {
		return destination.trim();
	}

	const convertedTo = postProcessing.converted_to;
	if (typeof convertedTo === 'string' && convertedTo.trim() !== '') {
		return `${originalFileName.replace(/\.[^./\\]+$/, '')}.${convertedTo.trim()}`;
	}

	return originalFileName;
}
