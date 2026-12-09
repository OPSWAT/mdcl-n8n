#!/usr/bin/env bash
# Node integration tests: loads dist/ into a real n8n and runs integration/workflows.json against
# integration/mock-mdcloud.js. Needs docker, jq, openssl, curl and a built dist/ (npm run build).
set -uo pipefail

# Pinned: the `execute --id --rawOutput`, `import:workflow --input` and `import:credentials --input`
# flags and the /rest/owner/setup and /rest/credentials/test routes were verified on this version.
N8N_IMAGE='n8nio/n8n:2.47.4@sha256:56a3f0d56c2888b53ca7d89de4aa3de702888f33667c96a1f1d7118548f979e9'
# The node's base URL is fixed, so inside the test network the mock answers as this host.
MDC_HOST='api.metadefender.com'
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SUMMARY=${GITHUB_STEP_SUMMARY:-/dev/stdout}
NODE='.data.resultData.runData["MetaDefender Cloud"][0].data.main[0][0]'
ERROR='.data.resultData.error'
# Worst case stays inside the job's 8 minutes: 90 s to boot, 30 s per import and 30 s per scenario
# (a scenario takes a few seconds; a hung one would otherwise wait out the node's 5 min poll timeout).
BOOT_TIMEOUT=90
STEP_TIMEOUT=30
N8N=
tmp=$(mktemp -d)
status=0

cleanup() {
	docker rm -f mdc-it-n8n mdc-it-mock >/dev/null 2>&1
	docker network rm mdc-it >/dev/null 2>&1
}
trap 'cleanup; rm -rf "$tmp"' EXIT
cleanup # leftovers of a killed run would make the docker run calls below fail

row() { # scenario, verifies, exit code of its check
	if [ "$3" -eq 0 ]; then result='✅ passed'; else result='❌ failed'; status=1; fi
	echo "| \`$1\` | $2 | $result |" >>"$SUMMARY"
}

# Runs an n8n CLI command in the container under the image's own `timeout`, which kills the command
# itself (no orphan holding the task broker port) and needs no GNU coreutils on the host.
n8n_cli() {
	docker exec -e N8N_RUNNERS_BROKER_PORT=5680 mdc-it-n8n timeout -k 5 "$STEP_TIMEOUT" n8n "$@"
}

# Runs one workflow and applies a jq filter to its execution JSON (the CLI prints log lines around it).
scenario() { # workflow id, verifies, jq filter
	n8n_cli execute --id="$1" --rawOutput >"$tmp/$1.out" 2>&1
	case $? in 137 | 143) echo "::error::scenario $1 timed out after ${STEP_TIMEOUT}s" ;; esac
	sed -n '/^{$/,/^}$/p' "$tmp/$1.out" | jq -e "$3" >/dev/null
	local code=$?
	[ "$code" -eq 0 ] || { echo "::error::scenario $1 failed"; tail -n 40 "$tmp/$1.out"; }
	row "$1" "$2" "$code"
}

printf '## Node integration tests\n\n| Scenario | Verifies | Result |\n|---|---|---|\n' >>"$SUMMARY"

# A throwaway cert for MDC_HOST, trusted by n8n only, so the node's real https:// calls reach the mock.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$MDC_HOST" -addext "subjectAltName=DNS:$MDC_HOST" \
	-keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null
chmod 755 "$tmp" && chmod 644 "$tmp"/*.pem

docker network create mdc-it >/dev/null
docker run -d --name mdc-it-mock --network mdc-it --network-alias "$MDC_HOST" \
	--sysctl net.ipv4.ip_unprivileged_port_start=443 -v "$ROOT:/repo:ro" -v "$tmp:/certs:ro" \
	--entrypoint node "$N8N_IMAGE" /repo/integration/mock-mdcloud.js /repo/__tests__/fixtures /certs >/dev/null
docker run -d --name mdc-it-n8n --network mdc-it -p 127.0.0.1::5678 -v "$ROOT:/repo:ro" -v "$tmp:/certs:ro" \
	-e N8N_CUSTOM_EXTENSIONS=/repo/dist -e NODE_EXTRA_CA_CERTS=/certs/cert.pem \
	-e N8N_DIAGNOSTICS_ENABLED=false -e N8N_VERSION_NOTIFICATIONS_ENABLED=false "$N8N_IMAGE" >/dev/null

N8N="http://$(docker port mdc-it-n8n 5678/tcp)"
setup() {
	until curl -sf --max-time 5 "$N8N/healthz/readiness" >/dev/null; do
		[ "$SECONDS" -lt "$BOOT_TIMEOUT" ] || return 1
		sleep 1
	done
	curl -sf --max-time 10 -c "$tmp/cookies" -o /dev/null -H 'Content-Type: application/json' "$N8N/rest/owner/setup" \
		-d '{"email":"ci@example.com","firstName":"CI","lastName":"Runner","password":"Integration-Tests-1"}' &&
		n8n_cli import:credentials --input=/repo/integration/credentials.json &&
		n8n_cli import:workflow --input=/repo/integration/workflows.json
}
SECONDS=0
setup >"$tmp/setup.out" 2>&1 || { echo '::error::n8n setup failed'; cat "$tmp/setup.out"; docker logs --tail 40 mdc-it-n8n; }

curl -sf --max-time 10 -b "$tmp/cookies" "$N8N/types/nodes.json" | jq -e 'any(.[]; .name == "CUSTOM.metaDefenderCloud")' >/dev/null
row 'node-loads' 'n8n lists the MetaDefender Cloud node built into `dist/`' $?

jq -c '{credentials: .[0]}' "$ROOT/integration/credentials.json" |
	curl -sf --max-time 10 -b "$tmp/cookies" -H 'Content-Type: application/json' -d @- "$N8N/rest/credentials/test" |
	jq -e '.data.status == "OK"' >/dev/null
row 'credential-test' "n8n's own credential test (\`GET /apikey/\`) succeeds" $?

scenario hash-found 'a known hash returns its report and verdict' "$NODE.json.metadefender.verdict == \"blocked\""
scenario hash-not-found 'an unknown hash fails the node with the 404' "$ERROR.httpCode == \"404\""
scenario file-scan 'an upload is polled past In Progress to a verdict' "$NODE.json.metadefender.verdict == \"clean\""
scenario deep-cdr 'the sanitized copy replaces the input file' "$NODE.binary.data.fileSize == \"9 B\" and $NODE.json.metadefender.sanitized.actionsRan == \"Sanitized\""
scenario rate-limit-retry 'a 429 is retried until the lookup succeeds' "$NODE.json.metadefender.status == \"completed\""
scenario invalid-api-key 'a 401 fails the node with the API message' "$ERROR.httpCode == \"401\" and ($ERROR.message | test(\"Authentication has failed\"))"

[ "$status" -eq 0 ] || docker logs mdc-it-mock
exit "$status"
