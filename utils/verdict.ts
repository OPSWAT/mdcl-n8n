import type { IDataObject } from 'n8n-workflow';

export type Verdict = 'clean' | 'blocked' | 'unknown';
export type SanitizationStatus = 'not_run' | 'failed' | 'succeeded';

export interface Sanitization {
	status: SanitizationStatus;
	/** MD Cloud's own words for why no copy exists; null unless status is `failed`. */
	reason: string | null;
}

/**
 * MetaDefender Cloud's own result labels mapped to the node's verdict. `process_info.result`
 * (`Allowed` / `Blocked`) is the workflow's decision; `scan_results.scan_all_result_a` values are
 * here only as the fallback for a report without one. Anything not listed (Unscannable, In Progress,
 * Not Scanned, Aborted, ...) is `unknown`.
 */
const RESULT_VERDICTS: Record<string, Verdict> = {
	allowed: 'clean',
	'no threat detected': 'clean',
	clean: 'clean',
	'skipped clean': 'clean',
	whitelisted: 'clean',
	blocked: 'blocked',
	infected: 'blocked',
	suspicious: 'blocked',
	'skipped dirty': 'blocked',
	blacklisted: 'blocked',
};

function mapResult(value: unknown): Verdict | undefined {
	return typeof value === 'string' ? RESULT_VERDICTS[value.trim().toLowerCase()] : undefined;
}

/**
 * The verdict is MD Cloud's decision on the report: the workflow owns scan behaviour, so
 * `process_info.result` wins and the engine aggregate is only reported next to it, never used to
 * overrule it. The node never counts engines or re-derives a verdict.
 */
export function getVerdict(report: IDataObject): Verdict {
	const processInfo = report.process_info as IDataObject | undefined;
	const decision = mapResult(processInfo?.result);
	if (decision) return decision;

	const scanResults = report.scan_results as IDataObject | undefined;
	return mapResult(scanResults?.scan_all_result_a) ?? 'unknown';
}

/** MD Cloud's name for the Deep CDR action in `post_processing.actions_ran` / `actions_failed`. */
const CDR_ACTION = 'sanitized';

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function listsCdr(actions: unknown): boolean {
	return typeof actions === 'string' && actions.toLowerCase().includes(CDR_ACTION);
}

/**
 * Whether Deep CDR produced a copy, read by evidence: no `sanitized` block
 * means the workflow never ran CDR; `actions_failed` naming the action is a failure explained by
 * `sanitization_details.failure_category`; a pointer to the copy (`file_path` / `data_id`) or the
 * action listed in `actions_ran` is success. `sanitized.result` / `sanitized.reason` are never read:
 * they mirror `process_info.result` / `blocked_reason`, the verdict on the file, not on the copy.
 */
export function getSanitizationStatus(report: IDataObject): Sanitization {
	const block = report.sanitized as IDataObject | undefined;
	if (!block || typeof block !== 'object' || Object.keys(block).length === 0) {
		return { status: 'not_run', reason: null };
	}

	const processInfo = report.process_info as IDataObject | undefined;
	const postProcessing = processInfo?.post_processing as IDataObject | undefined;
	const details = postProcessing?.sanitization_details as IDataObject | undefined;
	const failureReason = text(details?.failure_category) ?? text(postProcessing?.actions_failed);

	if (listsCdr(postProcessing?.actions_failed)) {
		return { status: 'failed', reason: failureReason ?? 'Deep CDR reported a failure' };
	}
	if (text(block.file_path) || text(block.data_id) || listsCdr(postProcessing?.actions_ran)) {
		return { status: 'succeeded', reason: null };
	}

	return { status: 'failed', reason: failureReason ?? 'Deep CDR produced no sanitized copy' };
}
