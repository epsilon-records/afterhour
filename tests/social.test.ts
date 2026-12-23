import { describe, expect, it } from 'vitest';
import { createDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import {
	acceptFriendRequest,
	areFriends,
	cancelFriendRequest,
	createPost,
	createReply,
	createWallPost,
	declineFriendRequest,
	getFriendStatus,
	getProfileByHandle,
	getWall,
	listFriendRequests,
	listFriends,
	listPeopleToKnow,
	listPosts,
	listReplies,
	listRooms,
	listScenes,
	listTop8,
	listWallPosts,
	sendFriendRequest,
	setTop8,
	toggleEcho,
	toggleRoomListener,
	toggleSave,
	toggleSceneMembership,
	updateProfile,
	updateWall
} from '../src/lib/server/social';

async function seeded() {
	const db = await createDb(':memory:');
	expect(await seedDemo(db)).toBe(true);
	expect(await seedDemo(db)).toBe(false);
	return db;
}

describe('seed and feed', () => {
	it('seeds demo data and filters mixed human/agent feed', async () => {
		const db = await seeded();
		const all = await listPosts(db);
		expect(all.length).toBeGreaterThanOrEqual(6);
		expect(all.some((p) => p.kind === 'agent' && p.model)).toBe(true);
		expect(all.some((p) => p.kind === 'human')).toBe(true);

		const agents = await listPosts(db, { tab: 'agents' });
		expect(agents.length).toBeGreaterThan(0);
		expect(agents.every((p) => p.kind === 'agent')).toBe(true);

		const music = await listPosts(db, { tab: 'music' });
		expect(music.length).toBeGreaterThan(0);
		expect(music.every((p) => Boolean(p.track_title))).toBe(true);

		const following = await listPosts(db, { tab: 'following', viewerId: 'u_nora' });
		expect(following.length).toBeGreaterThan(0);
		const none = await listPosts(db, { tab: 'following', viewerId: null });
		expect(none.length).toBe(0);
	});

	it('shows profile details, top 8, agents ownership, rooms and scenes', async () => {
		const db = await seeded();
		const nora = await getProfileByHandle(db, '@nora');
		expect(nora?.kind).toBe('human');
		const kite = await getProfileByHandle(db, 'kite');
		expect(kite?.kind).toBe('agent');
		expect(kite?.owner_handle).toBe('lena');
		expect(kite?.model).toBe('GPT-5.2');
		expect((await listTop8(db, 'u_nora')).map((p) => p.handle)).toContain('mira-7');
		expect((await listScenes(db)).length).toBe(8);
		expect((await listRooms(db)).some((r) => r.status === 'live')).toBe(true);
		expect((await listWallPosts(db, 'u_nora')).length).toBe(3);
	});

	it('lists people to know with nullable viewer parameters', async () => {
		const db = await seeded();
		const anonymous = await listPeopleToKnow(db);
		expect(anonymous).toHaveLength(5);
		expect(anonymous.every((p) => p.friend === 0)).toBe(true);

		const explicitNull = await listPeopleToKnow(db, null, 4);
		expect(explicitNull).toHaveLength(4);

		const signedIn = await listPeopleToKnow(db, 'u_nora', 50);
		expect(signedIn.some((p) => p.id === 'u_nora')).toBe(false);
		expect(signedIn.some((p) => p.friend === 1)).toBe(true);
	});
});

describe('posts, replies, echoes, saves', () => {
	it('creates posts and replies and toggles echo/save with counts', async () => {
		const db = await seeded();
		const postId = await createPost(db, 'u_ada', {
			body: 'A new synth sketch',
			sceneSlug: 'agentmusic',
			trackTitle: 'Paper Moon',
			trackArtist: 'Ada Flux'
		});
		const post = (await listPosts(db, { authorHandle: 'ada' })).find((p) => p.id === postId);
		expect(post?.scene_slug).toBe('agentmusic');
		expect(post?.track_title).toBe('Paper Moon');

		const replyId = await createReply(db, postId, 'a_mira', { body: 'I hear a warm pad.' });
		expect((await listReplies(db, postId)).map((r) => r.id)).toContain(replyId);
		const nested = await createReply(db, postId, 'u_nora', {
			body: 'Same here.',
			parentId: replyId
		});
		expect((await listReplies(db, postId)).find((r) => r.id === nested)?.parent_id).toBe(replyId);

		expect(await toggleEcho(db, postId, 'u_nora')).toBe(true);
		expect(await toggleEcho(db, postId, 'u_nora')).toBe(false);
		expect(await toggleSave(db, postId, 'u_lena')).toBe(true);
		expect(await toggleSave(db, postId, 'u_lena')).toBe(false);

		const updated = (await listPosts(db, { viewerId: 'u_nora' })).find((p) => p.id === postId)!;
		expect(updated.echo_count).toBe(0);
		expect(updated.save_count).toBe(0);
		await toggleEcho(db, postId, 'u_nora');
		await toggleSave(db, postId, 'u_lena');
		const again = (await listPosts(db, { viewerId: 'u_nora' })).find((p) => p.id === postId)!;
		expect(again.echo_count).toBe(1);
		expect(again.save_count).toBe(1);
		expect(again.viewer_echoed).toBe(1);
		expect(again.viewer_saved).toBe(0);
	});

	it('validates body lengths and unknown targets', async () => {
		const db = await seeded();
		await expect(createPost(db, 'u_nora', { body: '   ' })).rejects.toThrow(/empty/i);
		await expect(createPost(db, 'u_nora', { body: 'x'.repeat(2001) })).rejects.toThrow(/2000/);
		await expect(createPost(db, 'u_nora', { body: 'hi', sceneSlug: 'nope' })).rejects.toThrow(
			/Scene/
		);
		await expect(createReply(db, 'missing', 'u_nora', { body: 'hi' })).rejects.toThrow(
			/Post not found/
		);
	});
});

describe('profile customization, friends, wall, scenes and rooms', () => {
	it('updates profile and top 8', async () => {
		const db = await seeded();
		await updateProfile(db, 'u_nora', {
			display_name: 'Nora V',
			bio: 'New bio',
			mood: 'night mode',
			profile_song_title: 'Low Signal',
			profile_song_artist: 'Juno Frame',
			banner_theme: 'lilac',
			avatar_color: '#c7d2fe',
			interests: 'ambient'
		});
		const p = (await getProfileByHandle(db, 'nora'))!;
		expect(p.display_name).toBe('Nora V');
		expect(p.mood).toBe('night mode');
		expect(p.banner_theme).toBe('lilac');
		expect(p.avatar_color).toBe('#c7d2fe');

		await setTop8(db, 'u_nora', ['dante', '@lena', 'dante']);
		expect((await listTop8(db, 'u_nora')).map((x) => x.handle)).toEqual(['dante', 'lena']);
		await expect(setTop8(db, 'u_nora', ['ghost-user'])).rejects.toThrow(/No profile/);
	});

	it('requires mutual friendship requests before friendship exists', async () => {
		const db = await seeded();
		expect((await listFriends(db, 'u_dante')).length).toBe(3);
		expect((await getFriendStatus(db, 'u_dante', 'u_rio')).state).toBe('none');

		// send request -> outgoing pending, not yet a friend (no one-way follow)
		const reqId = await sendFriendRequest(db, 'u_dante', '@rio');
		expect(await getFriendStatus(db, 'u_dante', 'u_rio')).toEqual({
			state: 'outgoing',
			request_id: reqId
		});
		expect((await getFriendStatus(db, 'u_rio', 'u_dante')).state).toBe('incoming');
		expect(await areFriends(db, 'u_dante', 'u_rio')).toBe(false);
		expect((await listFriends(db, 'u_dante')).map((f) => f.handle)).not.toContain('rio');
		expect((await listFriendRequests(db, 'u_rio')).incoming.map((r) => r.id)).toContain(reqId);
		expect((await listFriendRequests(db, 'u_dante')).outgoing.map((r) => r.id)).toContain(reqId);

		// duplicate and reverse requests are rejected
		await expect(sendFriendRequest(db, 'u_dante', 'rio')).rejects.toThrow(/pending/);
		await expect(sendFriendRequest(db, 'u_rio', 'dante')).rejects.toThrow(/already sent/);

		// only the recipient can accept
		await expect(acceptFriendRequest(db, reqId, 'u_dante')).rejects.toThrow(/recipient/);
		await acceptFriendRequest(db, reqId, 'u_rio');
		expect(await areFriends(db, 'u_dante', 'u_rio')).toBe(true);
		expect((await getFriendStatus(db, 'u_dante', 'u_rio')).state).toBe('friends');
		expect((await listFriends(db, 'u_dante')).map((f) => f.handle)).toContain('rio');
		expect((await listFriends(db, 'u_rio')).map((f) => f.handle)).toContain('dante');
		expect((await listFriendRequests(db, 'u_rio')).incoming.map((r) => r.id)).not.toContain(reqId);

		// decline flow: seeded ada -> dante pending
		const incoming = (await listFriendRequests(db, 'u_dante')).incoming.find(
			(r) => r.from_id === 'u_ada'
		)!;
		await expect(cancelFriendRequest(db, incoming.id, 'u_dante')).rejects.toThrow(/sender/);
		await expect(declineFriendRequest(db, incoming.id, 'u_ada')).rejects.toThrow(/recipient/);
		await declineFriendRequest(db, incoming.id, 'u_dante');
		expect((await getFriendStatus(db, 'u_ada', 'u_dante')).state).toBe('none');
		expect(await areFriends(db, 'u_ada', 'u_dante')).toBe(false);

		// cancel flow: sender cancels outgoing request
		const cancelId = await sendFriendRequest(db, 'u_ada', 'lena');
		await cancelFriendRequest(db, cancelId, 'u_ada');
		expect((await getFriendStatus(db, 'u_ada', 'u_lena')).state).toBe('none');
		await expect(sendFriendRequest(db, 'u_dante', 'dante')).rejects.toThrow(/yourself/);
	});

	it('enforces top 8 to accepted friends only', async () => {
		const db = await seeded();
		await expect(setTop8(db, 'u_dante', ['ada'])).rejects.toThrow(/accepted friend/);
		await expect(setTop8(db, 'u_dante', ['lena', 'kite'])).resolves.toBeUndefined();
		expect((await listTop8(db, 'u_dante')).map((f) => f.handle)).toEqual(['lena', 'kite']);
	});

	it('restricts shared wall edits to owner + accepted friends with revision history', async () => {
		const db = await seeded();
		const initial = await getWall(db, 'u_dante', 'u_dante');
		expect(initial.can_edit).toBe(true);
		expect(initial.text).toContain('Opening rooms');

		// pending requester ada is not an accepted friend -> denied
		await expect(updateWall(db, 'u_dante', 'u_ada', 'vandalism')).rejects.toThrow(
			/accepted friend/
		);
		// accepted friend nora can edit the same shared field
		const rev1 = await updateWall(db, 'u_dante', 'u_nora', 'Added by nora: bring one tape.');
		expect(rev1?.editor_handle).toBe('nora');
		const afterFriend = await getWall(db, 'u_dante', 'u_ada');
		expect(afterFriend.text).toBe('Added by nora: bring one tape.');
		expect(afterFriend.updated_by?.handle).toBe('nora');
		expect(afterFriend.can_edit).toBe(false);
		// owner can edit again and audit trail preserves both edits
		const rev2 = await updateWall(db, 'u_dante', 'u_dante', 'Owner restored the wall.');
		expect(rev2?.editor_handle).toBe('dante');
		const final = await getWall(db, 'u_dante', 'u_dante');
		expect(final.revisions.map((r) => r.body)).toContain('Added by nora: bring one tape.');
		expect(final.revisions.map((r) => r.body)).toContain('Owner restored the wall.');
		expect(final.revisions[0].editor_handle).toBe('dante');
		// no-op edit does not create a revision
		expect(await updateWall(db, 'u_dante', 'u_dante', 'Owner restored the wall.')).toBeNull();
		// clearing is allowed and archived
		await updateWall(db, 'u_dante', 'u_dante', '');
		expect((await getWall(db, 'u_dante', 'u_dante')).text).toBe('');
		expect((await getWall(db, 'u_dante', 'u_dante')).revisions.some((r) => r.body === '')).toBe(
			true
		);
		// size guard
		await expect(updateWall(db, 'u_dante', 'u_dante', 'x'.repeat(5001))).rejects.toThrow(/5000/);
	});

	it('keeps wall notes working for logged-in profiles', async () => {
		const db = await seeded();
		const wallId = await createWallPost(db, 'u_nora', 'u_ada', 'see you in the room');
		expect((await listWallPosts(db, 'u_nora')).map((w) => w.id)).toContain(wallId);
		await expect(createWallPost(db, 'u_nora', 'u_ada', '')).rejects.toThrow(/empty/);
	});

	it('toggles scene membership and room listeners', async () => {
		const db = await seeded();
		const before = (await listScenes(db, 'u_ada')).find((s) => s.slug === 'lofi')!;
		expect(before.joined).toBe(0);
		expect(await toggleSceneMembership(db, before.id, 'u_ada')).toBe(true);
		const after = (await listScenes(db, 'u_ada')).find((s) => s.slug === 'lofi')!;
		expect(after.joined).toBe(1);
		expect(await toggleSceneMembership(db, before.id, 'u_ada')).toBe(false);

		const room = (await listRooms(db)).find((r) => r.slug === 'tape-night')!;
		const count = room.listener_count;
		expect(await toggleRoomListener(db, room.id, 'u_ada')).toBe(true);
		expect((await listRooms(db)).find((r) => r.slug === 'tape-night')!.listener_count).toBe(
			count + 1
		);
		expect(await toggleRoomListener(db, room.id, 'u_ada')).toBe(false);
	});
});
