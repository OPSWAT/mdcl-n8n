# Testing Guide

## Quick Start

```bash
# Run all tests
npm test

# Run tests in watch mode
npx jest --watch

# Run a specific test file
npx jest exampleHashLookup

# Run with verbose output
npx jest --verbose
```

## How to Write a New Test

### 1. Create the test file

Create a new `.test.ts` file in `__tests__/`. Name it after the operation you're testing:

```
__tests__/scanFile.test.ts
__tests__/scanFileDeepCdr.test.ts
```

### 2. Follow the 5-step pattern

Every test follows the same structure. See `exampleHashLookup.test.ts` for a working example.

```typescript
import nock from 'nock';
import { createMockExecuteContext } from './helpers/mockExecuteFunctions';
import myFixture from './fixtures/my-fixture.json';

const API_BASE = 'https://api.metadefender.com/v4';

describe('My Operation', () => {
	it('should do the thing', async () => {
		// Step 1: Set up nock to intercept the HTTP call
		nock(API_BASE)
			.get('/some/endpoint') // or .post(), .put(), etc.
			.matchHeader('apikey', 'dummy-api-key-123')
			.reply(200, myFixture);

		// Step 2: Create the mock n8n context
		const ctx = createMockExecuteContext(
			{ resource: 'scan', operation: 'submit' }, // node parameters
			[{ json: {} }], // input items
			{ apiKey: 'dummy-api-key-123' }, // credentials
		);

		// Step 3: Execute the node
		const node = new MyNode();
		const result = await node.execute.call(ctx);

		// Step 4: Assert on the output
		expect(result[0][0].json.someField).toBe('expectedValue');

		// Step 5: Verify all HTTP calls were made
		expect(nock.isDone()).toBe(true);
	});
});
```

### 3. Key concepts

#### `createMockExecuteContext(params, inputData, credentials, nodeConfig)`

Factory function that creates a mock of n8n's `IExecuteFunctions`. All arguments are optional:

- **`params`** (`IDataObject`, default: `{}`) — Node parameter values
- **`inputData`** (`INodeExecutionData[]`, default: `[{ json: {} }]`) — Items arriving from previous node
- **`credentials`** (`IDataObject`, default: `{ apiKey: 'dummy-api-key-123' }`) — Credential values
- **`nodeConfig`** (`Partial<INode>`, default: `{}`) — Override node metadata

The mock provides:

- `getNodeParameter`, `getCredentials`, `getInputData`, `getNode`, `continueOnFail`
- `helpers` — `httpRequest`, `requestWithAuthentication`, `prepareBinaryData`, `returnJsonArray`

Input items are **deep-frozen**: an operation that writes to an input item (its `json` or `binary`)
throws, so every test enforces "never mutate upstream content". Build the output as new objects.

#### `node.execute.call(ctx)`

n8n nodes use `this` to access the runtime context. `.call(ctx)` binds your mock as `this` so the node's `execute()` method works normally.

#### Nock

[Nock](https://github.com/nock/nock) intercepts HTTP requests at the network level:

- `nock.disableNetConnect()` — set globally in `jest.setup.ts`, tests cannot make real HTTP calls
- `nock.cleanAll()` — runs after every test automatically, interceptors don't leak
- `nock.isDone()` — returns `true` if all interceptors were called, use this to catch missing API calls

#### Fixtures

JSON files in `fixtures/` contain real (sanitized) MetaDefender Cloud API responses. Import them directly:

```typescript
import scanCompleteFixture from './fixtures/scan-complete.json';
```

## How to Add a New Fixture

1. Make a real API call (via curl, Postman, etc.) and save the JSON response
2. **Sanitize it** — remove any real API keys, PII, or internal URLs
3. Save it as `__tests__/fixtures/<descriptive-name>.json`
4. Format it with Prettier: `npm run format`

### Sanitization rules

- No API keys (`apikey` headers, query params)
- No real user emails or names
- No internal/private URLs (replace with `https://mock-...`)
- No session tokens or auth cookies
- Hash values from public malware samples are fine to keep

## Testing Error Scenarios

Use nock's `.reply()` with the appropriate HTTP status code:

```typescript
// 401 Unauthorized
nock(API_BASE).get('/hash/abc').reply(401, error401Fixture);

// 413 Payload Too Large
nock(API_BASE).post('/file').reply(413, error413Fixture);

// 429 Rate Limited
nock(API_BASE).get('/hash/abc').reply(429, error429Fixture);
```

Then assert the node throws:

```typescript
await expect(node.execute.call(ctx)).rejects.toThrow();
```

## Testing Polling Operations

For scan/CDR operations that poll until completion, chain multiple nock interceptors:

```typescript
// First poll — still in progress
nock(API_BASE).get(`/file/${dataId}`).reply(200, scanInProgressFixture);

// Second poll — complete
nock(API_BASE).get(`/file/${dataId}`).reply(200, scanCompleteFixture);
```

Nock serves responses in order, so the first `.get()` match returns the first reply, the second match returns the second reply.

## Available Fixtures

**Scan flow:**

- `scan-submit.json` — File submitted for scanning, queued (200)
- `scan-in-progress.json` — Scan running, 0% progress (200)
- `scan-complete.json` — Scan finished, no threats, 15 AV engines (200)

**Hash lookup:**

- `hash-found.json` — Infected file, 30 AV engines (200)
- `hash-not-found.json` — Hash not in database (404)

**CDR:**

- `cdr-submit.json` — File submitted for CDR (200)
- `cdr-in-progress.json` — CDR processing at 95% (200)
- `cdr-complete.json` — Sanitized, download URL included (200)

**Errors:**

- `error-401.json` — Authentication failure (401)
- `error-413.json` — Payload too large (413)
- `error-429.json` — Rate limit exceeded (429)
