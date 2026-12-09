import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodePropertyOptions,
} from 'n8n-workflow';

import { BUILT_IN_WORKFLOWS } from './constants';
import { mdcApiRequest } from './transport';

export interface WorkflowRef {
	/** What goes into the `rule` header: the account workflow's id, or the built-in rule string. */
	id: string;
	name: string;
}

/**
 * Lists the workflows the credential's API key can use. GET /apikey/ says whether the key belongs
 * to an organization; if so, GET /workflow needs the
 * organization_id header. Built-in rule combinations are appended so a key with no custom workflows
 * still has something to pick.
 */
export async function listWorkflows(
	this: IExecuteFunctions | ILoadOptionsFunctions,
): Promise<WorkflowRef[]> {
	const apiKeyInfo = (await mdcApiRequest.call(this, {
		method: 'GET',
		endpoint: '/apikey/',
	})) as IDataObject;
	const organization = apiKeyInfo.organization as IDataObject | undefined;
	const organizationId = organization?.organization_id;
	const headers: IDataObject =
		organizationId === undefined || organizationId === null
			? {}
			: { organization_id: String(organizationId) };

	const response = (await mdcApiRequest.call(this, {
		method: 'GET',
		endpoint: '/workflow',
		headers,
	})) as IDataObject;

	const workflows = new Map<string, WorkflowRef>();
	const data = Array.isArray(response.data) ? (response.data as IDataObject[]) : [];
	for (const entry of data) {
		const name = entry?.name;
		if (typeof name !== 'string' || name === '') continue;
		const id = entry.id;
		const value =
			typeof id === 'number' || (typeof id === 'string' && id !== '') ? String(id) : name;
		workflows.set(value, { id: value, name });
	}
	for (const rule of BUILT_IN_WORKFLOWS) {
		if (!workflows.has(rule)) workflows.set(rule, { id: rule, name: rule });
	}
	return [...workflows.values()];
}

/** loadOptions for the Workflow dropdown. */
export async function getWorkflows(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const workflows = await listWorkflows.call(this);

	return workflows.map(({ id, name }) => ({ name, value: id }));
}
