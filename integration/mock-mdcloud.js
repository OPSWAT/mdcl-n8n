// Mock MetaDefender Cloud for the integration job: plain Node, no dependencies. integration/run.sh
// gives it the network alias api.metadefender.com and a cert for that name, so the node's fixed
// https:// base URL reaches it unchanged.
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');

const [fixturesDir, certDir] = process.argv.slice(2);
const fixture = (name) =>
	JSON.parse(fs.readFileSync(path.join(fixturesDir, `${name}.json`), 'utf8'));
const SCAN_ID = fixture('scan-submit').data_id;
const CDR_ID = fixture('cdr-submit').data_id;
const seen = {};

function route(req) {
	const url = req.url.split('?')[0];
	const hit = (seen[`${req.method} ${url}`] = (seen[`${req.method} ${url}`] ?? 0) + 1);
	if (url === '/s3/sanitized.pdf') {
		return req.headers.apikey ? [400, 'apikey leaked to S3'] : [200, Buffer.from('SANITIZED')];
	}
	if (req.headers.apikey !== 'dummy-api-key-123') return [401, fixture('error-401')];
	if (url === '/v4/apikey/') return [200, fixture('apikey-personal')];
	if (url === '/v4/hash/' + 'A'.repeat(32)) return [200, fixture('hash-found')];
	if (url === '/v4/hash/' + 'B'.repeat(32)) return [404, fixture('hash-not-found')];
	if (url === '/v4/hash/' + 'C'.repeat(32)) {
		return hit === 1
			? [429, fixture('error-429'), { 'Retry-After': '1' }]
			: [200, fixture('hash-found')];
	}
	if (req.method === 'POST' && url === '/v4/file') {
		return [
			200,
			fixture(String(req.headers.rule).includes('sanitize') ? 'cdr-submit' : 'scan-submit'),
		];
	}
	if (url === `/v4/file/${SCAN_ID}`)
		return [200, fixture(hit === 1 ? 'scan-in-progress' : 'scan-complete')];
	if (url === `/v4/file/${CDR_ID}`) return [200, fixture('cdr-complete')];
	if (url === `/v4/file/converted/${CDR_ID}`) {
		return [
			200,
			{
				sanitizedFilePath: `https://${req.headers.host}/s3/sanitized.pdf?sig=1`,
				file_expired: false,
			},
		];
	}
	return [404, { error: { code: 404000, messages: [`mock: no route for ${req.method} ${url}`] } }];
}

https
	.createServer(
		{
			key: fs.readFileSync(path.join(certDir, 'key.pem')),
			cert: fs.readFileSync(path.join(certDir, 'cert.pem')),
		},
		(req, res) => {
			req.resume().on('end', () => {
				const [status, body, headers = {}] = route(req);
				const json = !Buffer.isBuffer(body);
				console.log(req.method, req.url, status);
				res.writeHead(status, {
					'Content-Type': json ? 'application/json' : 'application/octet-stream',
					...headers,
				});
				res.end(json ? JSON.stringify(body) : body);
			});
		},
	)
	.listen(443, () => console.log('mock MD Cloud on :443'));
