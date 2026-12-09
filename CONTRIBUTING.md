# Contributing

## MetaDefender Cloud API Requests

All MetaDefender Cloud API calls from node operations must go through `mdcApiRequest` from
`utils/transport.ts`.

Do not call `this.helpers.httpRequestWithAuthentication()` directly from node operations. The
transport helper centralizes credential loading, the API base URL, JSON and binary response
handling, and user-facing API error messages.

Example:

```ts
const response = await mdcApiRequest.call(
	this,
	{
		method: 'GET',
		endpoint: '/apikey/limits/status',
		responseFormat: 'json',
	},
	itemIndex,
);
```

When submitting a file, send the raw binary bytes through `mdcApiRequest` and set the request
content type to `application/octet-stream`:

```ts
const response = await mdcApiRequest.call(
	this,
	{
		method: 'POST',
		endpoint: '/file',
		body: fileBytes,
		headers: {
			filename: fileMetadata.fileName,
			'Content-Type': 'application/octet-stream',
		},
		responseFormat: 'json',
	},
	itemIndex,
);
```

The one download that does not go through `mdcApiRequest` is the Deep CDR sanitized copy:
`GET /file/converted/:data_id` (through the transport) returns a pre-signed S3 URL, and S3 authorizes
that URL from its query string. Fetch the bytes with `this.helpers.httpRequest` and **no** `apikey`
header, and never log the URL: anyone holding it can download the file until MD Cloud deletes it.

## Polling Async MetaDefender Operations

Async MetaDefender Cloud operations, such as file scanning and CDR, must use the shared polling
helper from `utils/poll.ts`.

Do not create custom polling loops in node operations. The helper centralizes the default poll
interval, timeout behavior, and timeout error message with the operation's `data_id`.

Example:

```ts
import { poll } from '../../utils/poll';
import { isScanResultDone } from '../../utils/helpers';

const dataId = this.getNodeParameter('dataId', itemIndex) as string;

const fetchScanResult = () =>
	mdcApiRequest.call(
		this,
		{
			method: 'GET',
			endpoint: `/file/${dataId}`,
			responseFormat: 'json',
		},
		itemIndex,
	);

const result = await poll(fetchScanResult, isScanResultDone, dataId);
```

Keep operation-specific completion logic in the `isDone` predicate so the polling helper stays reusable.
Reuse `isScanResultDone` (100% progress and the engines no longer In Progress) or `isSanitizeDone` from
`utils/helpers.ts`; 100% progress on its own is not a completed scan.

## Private Processing

The private-processing flag lives on the credential, not on the node: it applies to every file the
credential submits, the same way the other MetaDefender Cloud integrations store it next to the API key.

Do not add the header at a call site. `mdcApiRequest` applies it for `POST /file` only, so any future
submission path gets it without remembering to:

```ts
// utils/transport.ts
function withPrivateProcessing(
	options: MetaDefenderApiRequestOptions,
	privateProcessing: boolean,
): IDataObject | undefined {
	if (!privateProcessing || !isFileSubmission(options)) {
		return options.headers;
	}

	return { ...options.headers, privateprocessing: '1' };
}
```

Two rules when touching this:

- The header is **omitted entirely** when the flag is off — never sent as `privateprocessing: '0'`. This
  matches the other MetaDefender Cloud clients.
- Report what MetaDefender Cloud **applied**, not what was requested: `metadefender.privateProcessing`
  comes from the report's `private_processing` echo. A key whose license does not include private
  processing can have the header ignored, and that must stay visible.
