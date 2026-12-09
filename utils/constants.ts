export const MDC_CREDENTIAL_NAME = 'metaDefenderCloudApi';

export const MDC_BASE_URL = 'https://api.metadefender.com/v4';

export const MDC_DOCS = {
	apiReference: 'https://www.opswat.com/docs/mdcloud/metadefender-cloud-api-v4',
	statusCodes: 'https://www.opswat.com/docs/mdcloud/integrations/status-codes',
} as const;

/** Public MetaDefender Cloud report page; {kind} is `regular` for a data_id, `hash` for a hash. */
export const MDC_REPORT_URL = 'https://metadefender.com/results/file/{id}/{kind}/overview';

export const DEFAULT_POLL_INTERVAL_MS = 2000;
export const DEFAULT_POLL_TIMEOUT_MINUTES = 5;

export const MIN_POLL_INTERVAL_MS = 1;
export const MIN_POLL_TIMEOUT_MINUTES = 1;

/** HTTP 429 handling in the transport: honor Retry-After / X-RateLimit-Reset-In, else exponential backoff. */
export const RATE_LIMIT_MAX_RETRIES = 5;
export const RATE_LIMIT_BASE_BACKOFF_MS = 1000;
export const RATE_LIMIT_MAX_WAIT_MS = 60_000;

export const DEFAULT_WORKFLOW = 'multiscan';

/**
 * Built-in rule combinations offered next to the account's workflows, as MD Cloud names them.
 * Each is what goes into the `rule` header.
 */
export const BUILT_IN_WORKFLOWS = [
	'multiscan',
	'multiscan,unarchive',
	'multiscan,sanitize,unarchive',
];

/** MD Cloud deletes the Deep CDR sanitized copy this long after processing. */
export const SANITIZED_FILE_RETENTION_HOURS = 24;

/** `scan_results.scan_all_result_i` while engines are still running; 100% progress alone is not terminal. */
export const SCAN_RESULT_IN_PROGRESS = 255;
