import type { RequestHandler } from './$types';
import { actForOwner, type OwnerContext } from '$lib/server/agentPermissions';
import { listTop8, parseTop8, setTop8In } from '$lib/server/social';

async function currentTop8({ tx, ownerId }: OwnerContext) {
	return (await listTop8(tx, ownerId)).map(({ handle, display_name, kind }) => ({
		handle,
		display_name,
		kind
	}));
}

export const GET: RequestHandler = ({ request }) =>
	actForOwner(request, 'top8', 'owner_read', async (context) => ({
		response: { top8: await currentTop8(context) }
	}));

export const PUT: RequestHandler = ({ request }) =>
	actForOwner(request, 'top8', 'owner_top8', async (context) => {
		const handles = parseTop8(context.body.handles, context.ownerHandle);
		await setTop8In(context.tx, context.ownerId, handles);
		return { response: { top8: await currentTop8(context) }, used: { action: 'top8_replaced' } };
	});
