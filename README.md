# @opswat/n8n-nodes-metadefender-cloud

[n8n](https://n8n.io) community node for [OPSWAT MetaDefender Cloud](https://metadefender.com). Scan files in an n8n workflow, get the sanitized file back when Deep CDR runs, and look up files by hash.

What a scan does (engines, Deep CDR, and so on) is set by the **MetaDefender Cloud workflow** you select in the node. The node submits the file, reads the result, and passes it on.

## Installation

In a self-hosted n8n, go to **Settings > Community Nodes**, select **Install**, and enter `@opswat/n8n-nodes-metadefender-cloud`. For details, see [Installing community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).

## Credentials

Create a **MetaDefender Cloud API** credential and enter your [API key](https://www.opswat.com/docs/mdcloud/metadefender-cloud-api-v4). n8n stores the key encrypted and checks it against the API when you save.

**Private Processing** (off by default) asks MetaDefender Cloud not to retain the files this credential submits. It requires a license that includes it.

## Resources

### File

Scans the file in an input binary field and waits for the verdict, for up to 5 minutes.

| Parameter                       | Description                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------- |
| **Input Binary Field**          | Binary field that holds the file. Default: `data`.                                        |
| **Workflow Name or ID**         | MetaDefender Cloud workflow to apply, loaded from your account. Empty: `multiscan`.       |
| **Put Sanitized File in Field** | Deep CDR only. Binary field for the sanitized file. Empty: it replaces the original file. |

If the MetaDefender Cloud workflow runs Deep CDR, the sanitized file is written as binary data, so the next node uses it in place of the original. If Deep CDR fails, the node returns an error, unless the file was blocked.

### Hash

Looks up the report for one MD5, SHA1, or SHA256 hash per item, without uploading a file.

## Output

Each output item is your original item (`json` and `binary` unchanged) plus a `metadefender` object:

| Field                                        | Description                                          |
| -------------------------------------------- | ---------------------------------------------------- |
| `verdict`                                    | `clean`, `blocked`, or `unknown`                     |
| `blockedReason`                              | MetaDefender Cloud's reason for a block, as reported |
| `detectedEngines`, `totalEngines`, `engines` | Engine results                                       |
| `fileInfo`, `dataId`, `reportUrl`            | File details, scan ID, and link to the full report   |
| `raw`                                        | The full report. Only when **Simplify** is off.      |

The `verdict` follows the decision of the selected MetaDefender Cloud workflow: `clean` if it allowed the file, `blocked` if it blocked it. `unknown` means there is no decision yet, or the item failed.

## Routing on the verdict

Set **Output Mode** to **Split by Verdict** for two outputs, **Clean** and **Blocked**. Items with an `unknown` verdict go to the output set in **Unknown Verdicts**:

- **Blocked Output** (default): treat as blocked.
- **Clean Output**: treat as clean.

Errors follow n8n's **On Error** setting. With **Continue**, a failed item keeps its data, gets `verdict: unknown`, and is routed by **Unknown Verdicts**.

## Example

Webhook (file upload) → **MetaDefender Cloud** (File, Split by Verdict) →

- **Clean**: save the file to storage.
- **Blocked**: send an alert with `{{ $json.metadefender.blockedReason }}`.

A complete workflow is in [`examples/`](examples/): Gmail attachments are scanned, clean ones go to Google Drive, blocked ones label the email and raise a Teams alert. Import the JSON from **Workflows > Import from File**. To try a block, send yourself the [EICAR test file](https://www.eicar.org/download-anti-malware-testfile/).

## License and terms

(c) 2026 OPSWAT Inc. This software is licensed under the MIT License.

Use of the MetaDefender Cloud service through this node is subject to the OPSWAT Inc. Terms of Service (https://www.opswat.com/legal/terms-of-service).

Any access to or use of n8n software, services, APIs or other components is separately subject to the applicable licence agreements, terms of service and other terms established by n8n GmbH, as applicable to the relevant product, deployment and licensing arrangement.
