import type {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	IDataObject,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, sleep } from 'n8n-workflow';

import {
	MDC_BASE_URL,
	MDC_CREDENTIAL_NAME,
	MDC_DOCS,
	RATE_LIMIT_BASE_BACKOFF_MS,
	RATE_LIMIT_MAX_RETRIES,
	RATE_LIMIT_MAX_WAIT_MS,
} from './constants';

type MDCResponseFormat = 'json' | 'binary';

interface MetaDefenderCloudCredentials {
	privateProcessing?: boolean;
}

export interface MetaDefenderApiRequestOptions {
	method: IHttpRequestMethods;
	endpoint: string;
	qs?: IDataObject;
	body?: IHttpRequestOptions['body'];
	headers?: IDataObject;
	responseFormat?: MDCResponseFormat;
}

export async function mdcApiRequest(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	options: MetaDefenderApiRequestOptions,
	itemIndex = 0,
): Promise<unknown> {
	try {
		const credentials: MetaDefenderCloudCredentials = await this.getCredentials(
			MDC_CREDENTIAL_NAME,
			itemIndex,
		);

		const url = buildMetaDefenderUrl(options.endpoint);

		const responseFormat: MDCResponseFormat = options.responseFormat ?? 'json';

		const requestOptions: IHttpRequestOptions = {
			method: options.method,
			url,
			qs: options.qs,
			headers: withPrivateProcessing(options, credentials.privateProcessing === true),
			body: options.body,
			json: responseFormat === 'json',
			ignoreHttpStatusErrors: true,
			returnFullResponse: true,
		};

		if (responseFormat === 'binary') {
			requestOptions.encoding = 'arraybuffer';
		}

		return await requestWithRateLimitRetry.call(this, requestOptions);
	} catch (error) {
		const httpCode: string | undefined = getStatusCode(error);
		const retryAfter: string | undefined = getRetryAfterHeader(error);

		switch (httpCode) {
			case '400':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '400: Bad request', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '401':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '401: Invalid API key', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '403':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '403: Quota exceeded or forbidden', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '404': {
				const match = options.endpoint.match(/^\/file\/(?:converted\/)?([^/?#]+)(?:[/?#]|$)/);
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: match
						? `404: Data ID '${match[1]}' not found`
						: '404: Endpoint/entity was not found',
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			}
			case '405':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '405: CORS configuration missing', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '406':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '406: Payload type is not accepted', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '408':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '408: The request was over 60 seconds', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '413':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '413: File too large', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '429':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(
						error,
						'429: Rate limit exceeded or too many requests per second',
						httpCode,
					),
					description: retryAfter
						? `Retry after ${retryAfter}. See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`
						: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '500':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '500: Internal Server Error', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '501':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '501: CORS method is not implemented', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '503':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(
						error,
						'503: 3rd party service is not available (Mongo, Redis)',
						httpCode,
					),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '502':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '502: Bad Gateway', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			case '504':
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, '504: Gateway Timeout', httpCode),
					description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
			default:
				if (httpCode?.startsWith('5')) {
					throw new NodeApiError(this.getNode(), error as JsonObject, {
						message: mdcCustomErrorMessage(error, 'MetaDefender Cloud server error', httpCode),
						description: `See MetaDefender Cloud API status codes: ${MDC_DOCS.statusCodes}`,
						httpCode,
						itemIndex,
					});
				}

				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: mdcCustomErrorMessage(error, genericFailureMessage(error, httpCode), httpCode),
					description: `See MetaDefender Cloud API documentation: ${MDC_DOCS.statusCodes}`,
					httpCode,
					itemIndex,
				});
		}
	}
}

/**
 * Sends the request, retrying HTTP 429 with the server's Retry-After / X-RateLimit-Reset-In when
 * present and exponential backoff otherwise, up to RATE_LIMIT_MAX_RETRIES. Anything else, including
 * the final 429, is thrown for the caller's status-code mapping. Polling goes through here too, so a
 * rate limit mid-wait no longer aborts the scan.
 */
async function requestWithRateLimitRetry(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<unknown> {
	for (let attempt = 0; ; attempt++) {
		// Settle instead of try/catch so the retry decision is plain control flow; the outer
		// mdcApiRequest catch is the single place that turns failures into NodeApiError.
		const settled: { response?: IDataObject; error?: unknown } =
			await this.helpers.httpRequestWithAuthentication
				.call(this, MDC_CREDENTIAL_NAME, requestOptions)
				.then(
					(response: IDataObject) => ({ response }),
					(error: unknown) => ({ error }),
				);

		const failure =
			settled.error ?? (isHttpFailure(settled.response) ? settled.response : undefined);
		if (failure === undefined) {
			const response = settled.response as IDataObject;
			return response.body ?? response;
		}

		if (getStatusCode(failure) !== '429' || attempt >= RATE_LIMIT_MAX_RETRIES) {
			throw failure;
		}

		await sleep(rateLimitDelayMs(getRetryAfterHeader(failure), attempt));
	}
}

function isHttpFailure(response: unknown): boolean {
	const httpCode = getStatusCode(response);
	return httpCode !== undefined && Number(httpCode) >= 400;
}

function rateLimitDelayMs(retryAfter: string | undefined, attempt: number): number {
	const seconds = retryAfter === undefined ? NaN : Number.parseFloat(retryAfter);
	const delayMs =
		Number.isFinite(seconds) && seconds >= 0
			? seconds * 1000
			: RATE_LIMIT_BASE_BACKOFF_MS * 2 ** attempt;
	return Math.min(delayMs, RATE_LIMIT_MAX_WAIT_MS);
}

/**
 * MD Cloud reads `privateprocessing` on the upload itself, so the credential's flag is applied to file
 * submissions only — `POST /hash` uploads nothing and has nothing to retain. The header is absent
 * entirely when the flag is off, never sent as `0`.
 */
function withPrivateProcessing(
	options: MetaDefenderApiRequestOptions,
	privateProcessing: boolean,
): IDataObject | undefined {
	if (!privateProcessing || !isFileSubmission(options)) {
		return options.headers;
	}

	return { ...options.headers, privateprocessing: '1' };
}

function isFileSubmission(options: MetaDefenderApiRequestOptions): boolean {
	const endpoint = options.endpoint.startsWith('/') ? options.endpoint : `/${options.endpoint}`;

	return options.method === 'POST' && endpoint.replace(/\/+$/, '') === '/file';
}

function buildMetaDefenderUrl(endpoint: string): string {
	const normalizedEndpoint: string = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;

	return `${MDC_BASE_URL}${normalizedEndpoint}`;
}

function getStatusCode(error: unknown): string | undefined {
	if (!isObject(error)) {
		return undefined;
	}

	const statusCode: string | undefined =
		normalizeStatusCode(error.httpCode) ??
		normalizeStatusCode(error.http) ??
		normalizeStatusCode(error.statusCode) ??
		normalizeStatusCode(error.status);

	if (statusCode) {
		return statusCode;
	}

	const response: unknown = error.response;

	if (!isObject(response)) {
		return undefined;
	}

	return (
		normalizeStatusCode(response.httpCode) ??
		normalizeStatusCode(response.http) ??
		normalizeStatusCode(response.statusCode) ??
		normalizeStatusCode(response.status)
	);
}

function getRetryAfterHeader(error: unknown): string | undefined {
	if (!isObject(error)) {
		return undefined;
	}

	const headers: unknown = isObject(error.response) ? error.response.headers : error.headers;

	if (!isObject(headers)) {
		return undefined;
	}

	const retryAfter: unknown =
		headers['x-ratelimit-reset-in'] ?? headers['retry-after'] ?? headers['Retry-After'];

	if (typeof retryAfter === 'string') {
		return retryAfter;
	}

	if (typeof retryAfter === 'number') {
		return retryAfter.toString();
	}

	if (Array.isArray(retryAfter) && retryAfter.length > 0) {
		const firstRetryAfter = retryAfter[0];
		if (typeof firstRetryAfter === 'number') {
			return firstRetryAfter.toString();
		}
		if (typeof firstRetryAfter === 'string') {
			return firstRetryAfter;
		}
	}

	return undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
	//check if it is object, type guard to acces its keys
	return typeof value === 'object' && value !== null;
}

function normalizeStatusCode(value: unknown): string | undefined {
	if (typeof value === 'number' && value >= 200 && value <= 599) {
		return value.toString();
	}

	if (typeof value === 'string' && /^[2-5]\d{2}$/.test(value.trim())) {
		return value.trim();
	}

	return undefined;
}

/**
 * No HTTP status means the request never got an answer (missing credential, DNS, TLS): keep the
 * cause visible instead of the bare fallback.
 */
function genericFailureMessage(error: unknown, httpCode: string | undefined): string {
	const base = 'MetaDefender Cloud API request failed';
	return httpCode === undefined && error instanceof Error && error.message
		? `${base}: ${error.message}`
		: base;
}

function mdcCustomErrorMessage(
	error: unknown,
	fallbackMessage: string,
	httpCode: string | undefined,
): string {
	if (!isObject(error) || !isObject(error.body) || !isObject(error.body.error)) {
		return fallbackMessage;
	}

	const messages = error.body.error.messages;

	if (!Array.isArray(messages) || messages.length === 0 || !httpCode) {
		return fallbackMessage;
	}
	return `${httpCode}: ${messages.join(' ')}`;
}
