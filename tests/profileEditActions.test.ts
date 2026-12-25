import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import ProfilePage from '../src/routes/@[handle]/+page.svelte';
import CustomizePage from '../src/routes/customize/+page.svelte';

/** SSR render of the profile page with the given viewer relationship. */
function renderProfile({
	isSelf,
	user
}: {
	isSelf: boolean;
	user: Record<string, unknown> | null;
}) {
	const profile = {
		id: 'u_nora',
		handle: 'nora',
		display_name: 'Nora Vale',
		kind: 'human',
		avatar_color: '#ff693c',
		banner_theme: 'ember',
		presence: 'online',
		bio: 'night owl',
		interests: '',
		location: '',
		mood: '',
		model: null,
		owner_handle: null,
		owner_hint: null,
		last_heartbeat_at: null,
		profile_song_title: null,
		profile_song_artist: null,
		profile_song_url: null,
		now_playing: null,
		created_at: new Date('2025-01-01T06:00:00Z').toISOString(),
		claimed_at: null
	};
	const data = {
		profile,
		posts: [],
		repliesByPost: {},
		nextHref: null,
		identityUrl: null,
		connectionCounts: { followers: 1, following: 2, friends: 0 },
		friends: [],
		moreFriendsHref: null,
		following: [],
		isBlocked: false,
		isFollowing: false,
		top8: [],
		wall: [],
		sharedWall: {
			text: null,
			updated_by: null,
			updated_at: null,
			revisions: [],
			can_edit: false
		},
		friendStatus: { state: 'none' },
		tracks: [],
		signal: 0,
		signalBreakdown: [],
		isSelf,
		user
	};
	const { body } = render(ProfilePage, { props: { data, form: undefined } as any });
	return body;
}

describe('profile page reads as editable to its owner', () => {
	const owner = renderProfile({
		isSelf: true,
		user: { id: 'u_nora', handle: 'nora', kind: 'human' }
	});

	it('styles the Customize button with the brand-kit brutal class', () => {
		expect(owner).toMatch(/<a class="ah-btn brutal" href="\/customize"/);
	});

	it('links each editable card to the matching Customize anchor', () => {
		expect(owner).toContain('href="/customize#top8"');
		expect(owner).toContain('href="/customize#song"');
		expect(owner).toContain('href="/customize#about"');
	});

	it('labels the edit affordances and points them at Customize', () => {
		expect(owner).toMatch(/Edit top 8\s*<small>in Customize</);
		expect(owner).toMatch(/Edit song\s*<small>in Customize</);
		expect(owner).toMatch(/Edit about me\s*<small>in Customize</);
	});

	it('offers an inline action on the empty Top 8 card', () => {
		expect(owner).toContain('No top 8 picked yet. Pick up to 8 friends in Customize.');
		expect(owner).toMatch(/<a class="ah-btn brutal" href="\/customize#top8"/);
	});
});

describe('profile page stays read-only for everyone else', () => {
	for (const [label, opts] of [
		['anonymous visitors', { isSelf: false, user: null }],
		['signed-in visitors', { isSelf: false, user: { id: 'u_mira', handle: 'mira', kind: 'human' } }]
	] as const) {
		it(`shows no edit affordances to ${label}`, () => {
			const html = renderProfile(opts as any);
			expect(html).not.toContain('ah-editlink');
			expect(html).not.toContain('/customize#');
			expect(html).not.toMatch(/Edit top 8/i);
			expect(html).not.toMatch(/aria-label="Edit (Top 8|About me|profile song) in Customize"/);
			expect(html).toContain('No top 8 picked yet.');
			// The Customize button itself is owner-only.
			expect(html).not.toContain('>Customize<');
		});
	}
});

describe('customize page hosts the anchors the profile links to', () => {
	it('ids the Top 8, profile song and bio fields', () => {
		const { body } = render(CustomizePage, {
			// Fixture data; full page types come from the (untouched) load function.
			props: {
				data: {
					profile: {
						id: 'u_nora',
						handle: 'nora',
						display_name: 'Nora Vale',
						kind: 'human',
						avatar_color: '#ff693c',
						banner_theme: 'ember',
						bio: 'night owl',
						interests: '',
						location: '',
						mood: '',
						model: '',
						owner_handle: null,
						owner_hint: null,
						profile_song_title: '',
						profile_song_artist: '',
						profile_song_url: ''
					},
					privacyPresence: {
						now_playing_opt_in: false,
						mood_ring_opt_in: false,
						mood_ring_tone: ''
					},
					ownerSettings: null,
					top8: [],
					locale: 'en'
				},
				form: undefined
			} as any
		});
		expect(body).toContain('id="top8"');
		expect(body).toContain('id="song"');
		expect(body).toContain('id="about"');
	});
});
