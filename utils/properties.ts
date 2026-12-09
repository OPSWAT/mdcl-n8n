import type { INodeTypeDescription } from 'n8n-workflow';

const SIMPLIFY_DESCRIPTION =
	'Whether to return a simplified version of the response instead of the raw data';
const SIMPLIFY_HINT = 'Off: also includes the full report under metadefender.raw.';
const OUTPUT_MODE_OPTIONS = [
	{
		name: 'Single Output',
		value: 'single',
		description: 'Return all items through a single output',
	},
	{
		name: 'Split by Verdict',
		value: 'split',
		description: 'Route blocked items to a second output; clean items stay on the first',
	},
];
const OUTPUT_MODE_DESCRIPTION =
	'Choose whether results are returned through one output or split by verdict';

// ponytail: one action per resource, so there is no Operation field: File scans the input file,
// Hash looks a hash up. Add an `operation` property back only when a resource gets a second action.
export const metaDefenderCloudProperties: INodeTypeDescription['properties'] = [
	{
		displayName: 'Resource',
		name: 'resource',
		type: 'options',
		noDataExpression: true,
		options: [
			{
				name: 'File',
				value: 'file',
				description: 'Scan the input file with the selected workflow',
			},
			{
				name: 'Hash',
				value: 'hash',
				description: 'Look up the scan report of a file by its hash',
			},
		],
		default: 'file',
	},

	// ---- File ----
	{
		displayName: 'Input Binary Field',
		name: 'binaryPropertyName',
		type: 'string',
		default: 'data',
		required: true,
		displayOptions: {
			show: {
				resource: ['file'],
			},
		},
		description: 'The name of the input binary field containing the file to submit',
		hint: 'Field on the incoming item that holds the file.',
	},
	{
		displayName: 'Workflow Name or ID',
		name: 'workflow',
		type: 'options',
		typeOptions: {
			loadOptionsMethod: 'getWorkflows',
		},
		default: '',
		description:
			'MetaDefender Cloud workflow to apply, loaded from your account. Leave empty for multiscan. When the workflow runs Deep CDR, the sanitized copy replaces the file. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
		displayOptions: {
			show: {
				resource: ['file'],
			},
		},
	},
	{
		displayName: 'Put Sanitized File in Field',
		name: 'outputBinaryProperty',
		type: 'string',
		default: '',
		placeholder: 'e.g. sanitized',
		displayOptions: {
			show: {
				resource: ['file'],
			},
		},
		description:
			'When the workflow runs Deep CDR: the name of the output binary field to write the sanitized copy to. Leave empty to replace the original file in the input binary field.',
		hint: 'Deep CDR only. Empty: the sanitized copy replaces the original.',
	},

	// ---- Hash ----
	{
		displayName: 'Hash Source',
		name: 'hashSource',
		type: 'options',
		options: [
			{
				name: 'Enter Hash',
				value: 'manual',
				description: 'Type or map a MD5, SHA1, or SHA256 hash',
			},
			{
				name: 'Hash of Input File',
				value: 'file',
				description: 'Compute the SHA256 of the input binary file, then look it up',
			},
		],
		default: 'manual',
		displayOptions: {
			show: {
				resource: ['hash'],
			},
		},
	},
	{
		displayName: 'Hash',
		name: 'hash',
		type: 'string',
		required: true,
		default: '',
		placeholder: '6A5C19D9FFE8804586E8F4C0DFCC66DE',
		displayOptions: {
			show: {
				resource: ['hash'],
				hashSource: ['manual'],
			},
		},
		description: 'MD5, SHA1, or SHA256 hash to look up',
	},
	{
		displayName: 'Input Binary Field',
		name: 'hashBinaryPropertyName',
		type: 'string',
		default: 'data',
		required: true,
		displayOptions: {
			show: {
				resource: ['hash'],
				hashSource: ['file'],
			},
		},
		hint: 'Field on the incoming item that holds the file. Nothing is uploaded: only its SHA256 is looked up.',
	},

	// ---- Output shape ----
	{
		displayName: 'Simplify',
		name: 'simplify',
		type: 'boolean',
		default: true,
		displayOptions: {
			show: {
				resource: ['file'],
			},
		},
		description: SIMPLIFY_DESCRIPTION,
		hint: SIMPLIFY_HINT,
	},
	{
		displayName: 'Simplify',
		name: 'simplify',
		type: 'boolean',
		default: true,
		displayOptions: {
			show: {
				resource: ['hash'],
			},
		},
		description: SIMPLIFY_DESCRIPTION,
		hint: SIMPLIFY_HINT,
	},
	{
		displayName: 'Output Mode',
		name: 'outputMode',
		type: 'options',
		options: OUTPUT_MODE_OPTIONS,
		default: 'single',
		displayOptions: {
			show: {
				resource: ['file'],
			},
		},
		description: OUTPUT_MODE_DESCRIPTION,
	},
	{
		displayName: 'Output Mode',
		name: 'outputMode',
		type: 'options',
		options: OUTPUT_MODE_OPTIONS,
		default: 'single',
		displayOptions: {
			show: {
				resource: ['hash'],
			},
		},
		description: OUTPUT_MODE_DESCRIPTION,
	},
	{
		displayName: 'Unknown Verdicts',
		name: 'unknownVerdictOutput',
		type: 'options',
		options: [
			{
				name: 'Blocked Output (Fail Closed)',
				value: 'blocked',
				description: 'Items without a decision are treated as blocked',
			},
			{
				name: 'Clean Output (Fail Open)',
				value: 'clean',
				description: 'Items without a decision continue with the clean ones',
			},
		],
		default: 'blocked',
		displayOptions: {
			show: {
				outputMode: ['split'],
			},
		},
		description:
			'Where to send items MetaDefender Cloud has not decided on: reports still in progress, and failed items when On Error is set to Continue',
	},
];
