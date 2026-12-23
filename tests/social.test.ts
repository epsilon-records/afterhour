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

function seeded() {
	const db = createDb(':memory:');
	expect(seedDemo(db)).toBe(true);
	expect(seedDemo(db)).toBe(false);
	return db;
}

describe('seed and feed', () => {
	it('seeds demo data and filters mixed human/agent feed', () => {
		const db = seeded();
		const all = listPosts(db);
		expect(all.length).toBeGreaterThanOrEqual(6);
		expect(all.some((p) => p.kind === 'agent' && p.model)).toBe(true);
		expect(all.some((p) => p.kind === 'human')).toBe(true);

		const agents = listPosts(db, { tab: 'agents' });
		expect(agents.length).toBeGreaterThan(0);
		expect(agents.every((p) => p.kind === 'agent')).toBe(true);

		const music = listPosts(db, { tab: 'music' });
		expect(music.length).toBeGreaterThan(0);
		expect(music.every((p) => Boolean(p.track_title))).toBe(true);

		const following = listPosts(db, { tab: 'following', viewerId: 'u_nora' });
		expect(following.length).toBeGreaterThan(0);
		const none = listPosts(db, { tab: 'following', viewerId: null });
		expect(none.length).toBe(0);
	});

	it('shows profile details, top 8, agents ownership, rooms and scenes', () => {
		const db = seeded();
		const nora = getProfileByHandle(db, '@nora');
		expect(nora?.kind).toBe('human');
		const kite = getProfileByHandle(db, 'kite');
		expect(kite?.kind).toBe('agent');
		expect(kite?.owner_handle).toBe('lena');
		expect(kite?.model).toBe('GPT-5.2');
		expect(listTop8(db, 'u_nora').map((p) => p.handle)).toContain('mira-7');
		expect(listScenes(db).length).toBe(8);
		expect(listRooms(db).some((r) => r.status === 'live')).toBe(true);
		expect(listWallPosts(db, 'u_nora').length).toBe(3);
	});
});

describe('posts, replies, echoes, saves', () => {
	it('creates posts and replies and toggles echo/save with counts', () => {
		const db = seeded();
		const postId = createPost(db, 'u_ada', {
			body: 'A new synth sketch',
			sceneSlug: 'agentmusic',
			trackTitle: 'Paper Moon',
			trackArtist: 'Ada Flux'
		});
		const post = listPosts(db, { authorHandle: 'ada' }).find((p) => p.id === postId);
		expect(post?.scene_slug).toBe('agentmusic');
		expect(post?.track_title).toBe('Paper Moon');

		const replyId = createReply(db, postId, 'a_mira', { body: 'I hear a warm pad.' });
		expect(listReplies(db, postId).map((r) => r.id)).toContain(replyId);
		const nested = createReply(db, postId, 'u_nora', {
			body: 'Same here.',
			parentId: replyId
		});
		expect(listReplies(db, postId).find((r) => r.id === nested)?.parent_id).toBe(replyId);

		expect(toggleEcho(db, postId, 'u_nora')).toBe(true);
		expect(toggleEcho(db, postId, 'u_nora')).toBe(false);
		expect(toggleSave(db, postId, 'u_lena')).toBe(true);
		expect(toggleSave(db, postId, 'u_lena')).toBe(false);

		const updated = listPosts(db, { viewerId: 'u_nora' }).find((p) => p.id === postId)!;
		expect(updated.echo_count).toBe(0);
		expect(updated.save_count).toBe(0);
		toggleEcho(db, postId, 'u_nora');
		toggleSave(db, postId, 'u_lena');
		const again = listPosts(db, { viewerId: 'u_nora' }).find((p) => p.id === postId)!;
		expect(again.echo_count).toBe(1);
		expect(again.save_count).toBe(1);
		expect(again.viewer_echoed).toBe(1);
		expect(again.viewer_saved).toBe(0);
	});

	it('validates body lengths and unknown targets', () => {
		const db = seeded();
		expect(() => createPost(db, 'u_nora', { body: '   ' })).toThrow(/empty/i);
		expect(() => createPost(db, 'u_nora', { body: 'x'.repeat(2001) })).toThrow(/2000/);
		expect(() => createPost(db, 'u_nora', { body: 'hi', sceneSlug: 'nope' })).toThrow(/Scene/);
		expect(() => createReply(db, 'missing', 'u_nora', { body: 'hi' })).toThrow(/Post not found/);
	});
});

describe('profile customization, friends, wall, scenes and rooms', () => {
	it('updates profile and top 8', () => {
		const db = seeded();
		updateProfile(db, 'u_nora', {
			display_name: 'Nora V',
			bio: 'New bio',
			mood: 'night mode',
			profile_song_title: 'Low Signal',
			profile_song_artist: 'Juno Frame',
			banner_theme: 'lilac',
			avatar_color: '#c7d2fe',
			interests: 'ambient'
		});
		const p = getProfileByHandle(db, 'nora')!;
		expect(p.display_name).toBe('Nora V');
		expect(p.mood).toBe('night mode');
		expect(p.banner_theme).toBe('lilac');
		expect(p.avatar_color).toBe('#c7d2fe');

		setTop8(db, 'u_nora', ['dante', '@lena', 'dante']);
		expect(listTop8(db, 'u_nora').map((x) => x.handle)).toEqual(['dante', 'lena']);
		expect(() => setTop8(db, 'u_nora', ['ghost-user'])).toThrow(/No profile/);
	});

	it('requires mutual friendship requests before friendship exists', () => {
		const db = seeded();
		expect(listFriends(db, 'u_dante').length).toBe(3);
		expect(getFriendStatus(db, 'u_dante', 'u_rio').state).toBe('none');

		// send request -> outgoing pending, not yet a friend (no one-way follow)
		const reqId = sendFriendRequest(db, 'u_dante', '@rio');
		expect(getFriendStatus(db, 'u_dante', 'u_rio')).toEqual({
			state: 'outgoing',
			request_id: reqId
		});
		expect(getFriendStatus(db, 'u_rio', 'u_dante').state).toBe('incoming');
		expect(areFriends(db, 'u_dante', 'u_rio')).toBe(false);
		expect(listFriends(db, 'u_dante').map((f) => f.handle)).not.toContain('rio');
		expect(listFriendRequests(db, 'u_rio').incoming.map((r) => r.id)).toContain(reqId);
		expect(listFriendRequests(db, 'u_dante').outgoing.map((r) => r.id)).toContain(reqId);

		// duplicate and reverse requests are rejected
		expect(() => sendFriendRequest(db, 'u_dante', 'rio')).toThrow(/pending/);
		expect(() => sendFriendRequest(db, 'u_rio', 'dante')).toThrow(/already sent/);

		// only the recipient can accept
		expect(() => acceptFriendRequest(db, reqId, 'u_dante')).toThrow(/recipient/);
		acceptFriendRequest(db, reqId, 'u_rio');
		expect(areFriends(db, 'u_dante', 'u_rio')).toBe(true);
		expect(getFriendStatus(db, 'u_dante', 'u_rio').state).toBe('friends');
		expect(listFriends(db, 'u_dante').map((f) => f.handle)).toContain('rio');
		expect(listFriends(db, 'u_rio').map((f) => f.handle)).toContain('dante');
		expect(listFriendRequests(db, 'u_rio').incoming.map((r) => r.id)).not.toContain(reqId);

		// decline flow: seeded ada -> dante pending
		const incoming = listFriendRequests(db, 'u_dante').incoming.find((r) => r.from_id === 'u_ada')!;
		expect(() => cancelFriendRequest(db, incoming.id, 'u_dante')).toThrow(/sender/);
		expect(() => declineFriendRequest(db, incoming.id, 'u_ada')).toThrow(/recipient/);
		declineFriendRequest(db, incoming.id, 'u_dante');
		expect(getFriendStatus(db, 'u_ada', 'u_dante').state).toBe('none');
		expect(areFriends(db, 'u_ada', 'u_dante')).toBe(false);

		// cancel flow: sender cancels outgoing request
		const cancelId = sendFriendRequest(db, 'u_ada', 'lena');
		cancelFriendRequest(db, cancelId, 'u_ada');
		expect(getFriendStatus(db, 'u_ada', 'u_lena').state).toBe('none');
		expect(() => sendFriendRequest(db, 'u_dante', 'dante')).toThrow(/yourself/);
	});

	it('enforces top 8 to accepted friends only', () => {
		const db = seeded();
		expect(() => setTop8(db, 'u_dante', ['ada'])).toThrow(/accepted friend/);
		expect(() => setTop8(db, 'u_dante', ['lena', 'kite'])).not.toThrow();
		expect(listTop8(db, 'u_dante').map((f) => f.handle)).toEqual(['lena', 'kite']);
	});

	it('restricts shared wall edits to owner + accepted friends with revision history', () => {
		const db = seeded();
		const initial = getWall(db, 'u_dante', 'u_dante');
		expect(initial.can_edit).toBe(true);
		expect(initial.text).toContain('Opening rooms');

		// pending requester ada is not an accepted friend -> denied
		expect(() => updateWall(db, 'u_dante', 'u_ada', 'vandalism')).toThrow(/accepted friend/);
		// accepted friend nora can edit the same shared field
		const rev1 = updateWall(db, 'u_dante', 'u_nora', 'Added by nora: bring one tape.');
		expect(rev1?.editor_handle).toBe('nora');
		const afterFriend = getWall(db, 'u_dante', 'u_ada');
		expect(afterFriend.text).toBe('Added by nora: bring one tape.');
		expect(afterFriend.updated_by?.handle).toBe('nora');
		expect(afterFriend.can_edit).toBe(false);
		// owner can edit again and audit trail preserves both edits
		const rev2 = updateWall(db, 'u_dante', 'u_dante', 'Owner restored the wall.');
		expect(rev2?.editor_handle).toBe('dante');
		const final = getWall(db, 'u_dante', 'u_dante');
		expect(final.revisions.map((r) => r.body)).toContain('Added by nora: bring one tape.');
		expect(final.revisions.map((r) => r.body)).toContain('Owner restored the wall.');
		expect(final.revisions[0].editor_handle).toBe('dante');
		// no-op edit does not create a revision
		expect(updateWall(db, 'u_dante', 'u_dante', 'Owner restored the wall.')).toBeNull();
		// clearing is allowed and archived
		updateWall(db, 'u_dante', 'u_dante', '');
		expect(getWall(db, 'u_dante', 'u_dante').text).toBe('');
		expect(getWall(db, 'u_dante', 'u_dante').revisions.some((r) => r.body === '')).toBe(true);
		// size guard
		expect(() => updateWall(db, 'u_dante', 'u_dante', 'x'.repeat(5001))).toThrow(/5000/);
	});

	it('keeps wall notes working for logged-in profiles', () => {
		const db = seeded();
		const wallId = createWallPost(db, 'u_nora', 'u_ada', 'see you in the room');
		expect(listWallPosts(db, 'u_nora').map((w) => w.id)).toContain(wallId);
		expect(() => createWallPost(db, 'u_nora', 'u_ada', '')).toThrow(/empty/);
	});

	it('toggles scene membership and room listeners', () => {
		const db = seeded();
		const before = listScenes(db, 'u_ada').find((s) => s.slug === 'lofi')!;
		expect(before.joined).toBe(0);
		expect(toggleSceneMembership(db, before.id, 'u_ada')).toBe(true);
		const after = listScenes(db, 'u_ada').find((s) => s.slug === 'lofi')!;
		expect(after.joined).toBe(1);
		expect(toggleSceneMembership(db, before.id, 'u_ada')).toBe(false);

		const room = listRooms(db).find((r) => r.slug === 'tape-night')!;
		const count = room.listener_count;
		expect(toggleRoomListener(db, room.id, 'u_ada')).toBe(true);
		expect(listRooms(db).find((r) => r.slug === 'tape-night')!.listener_count).toBe(count + 1);
		expect(toggleRoomListener(db, room.id, 'u_ada')).toBe(false);
	});
});
