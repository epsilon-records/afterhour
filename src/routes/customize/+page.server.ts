import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getProfileById, listTop8, setTop8, updateProfile } from '$lib/server/social';
import { getOwnNowPlayingPreferences, updateNowPlayingAndMoodRing } from '$lib/server/nowPlaying';
import {
	listOwnedAgents,
	listPermissionEvents,
	parsePermissions,
	setAgentPermissions
} from '$lib/server/agentPermissions';
import { errorStatus } from '$lib/server/errors';
import { getAutoAccept, setAutoAccept } from '$lib/server/friendAutoAccept';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) throw redirect(303, '/login?next=/customize');
	const db = await getDb();
	const profile = await getProfileById(db, locals.user.id);
	if (!profile) throw redirect(303, '/login');
	const privacyPresence = await getOwnNowPlayingPreferences(db, locals.user.id);
	return {
		seo: pageSeo({
			title: 'Customize your profile',
			description:
				'Edit your Afterhour display name, bio, mood, profile song, banner theme, avatar color, interests and top 8 friends.',
			path: '/customize',
			noindex: true
		}),
		profile,
		privacyPresence,
		ownerSettings:
			locals.user.kind === 'human'
				? {
						agents: await listOwnedAgents(db, locals.user.id),
						events: await listPermissionEvents(db, locals.user.id),
						autoAccept: await getAutoAccept(db, locals.user.id)
					}
				: null,
		top8: (await listTop8(db, locals.user.id)).map((p) => p.handle)
	};
};

export const actions: Actions = {
	save: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/customize');
		const db = await getDb();
		const form = await request.formData();
		const str = (key: string) => String(form.get(key) ?? '');
		try {
			await updateProfile(db, locals.user.id, {
				display_name: str('display_name'),
				bio: str('bio'),
				location: str('location'),
				mood: str('mood'),
				profile_song_title: str('profile_song_title'),
				profile_song_artist: str('profile_song_artist'),
				profile_song_url: str('profile_song_url'),
				banner_theme: str('banner_theme'),
				avatar_color: str('avatar_color'),
				interests: str('interests'),
				owner_hint: str('owner_hint')
			});
			const rawTop8 = str('top8')
				.split(/[\s,]+/)
				.map((s) => s.trim())
				.filter(Boolean);
			await setTop8(db, locals.user.id, rawTop8);
			return { success: true, action: 'save' };
		} catch (err) {
			return fail(400, { error: (err as Error).message, action: 'save' });
		}
	},
	saveAgentPermissions: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/customize');
		const form = await request.formData();
		try {
			await setAgentPermissions(
				await getDb(),
				locals.user.id,
				String(form.get('agent') ?? ''),
				parsePermissions(form.getAll('permission'))
			);
			return { ownerSettingsSaved: true };
		} catch (err) {
			return fail(errorStatus(err), { ownerSettingsError: (err as Error).message });
		}
	},
	saveAutoAccept: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/customize');
		const form = await request.formData();
		try {
			await setAutoAccept(await getDb(), locals.user.id, {
				enabled: form.get('enabled') === 'on',
				handles: String(form.get('handles') ?? '').split(/[\s,]+/)
			});
			return { ownerSettingsSaved: true };
		} catch (err) {
			return fail(errorStatus(err), { ownerSettingsError: (err as Error).message });
		}
	},
	savePrivacyPresence: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/customize');
		const db = await getDb();
		const form = await request.formData();
		try {
			const nowPlayingOptIn = form.get('now_playing_opt_in') === 'on';
			const moodRingOptIn = form.get('mood_ring_opt_in') === 'on';
			const tone = String(form.get('mood_ring_tone') ?? '').trim();
			await updateNowPlayingAndMoodRing(db, locals.user.id, {
				now_playing_opt_in: nowPlayingOptIn,
				mood_ring_opt_in: moodRingOptIn,
				mood_ring_tone: tone || null
			});
			return { success: true, action: 'savePrivacyPresence' };
		} catch (err) {
			return fail(400, { error: (err as Error).message, action: 'savePrivacyPresence' });
		}
	},
	clearNowPlaying: async ({ locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/customize');
		const db = await getDb();
		try {
			await updateNowPlayingAndMoodRing(db, locals.user.id, {
				clear_now_playing: true,
				mood_ring_tone: null
			});
			return { success: true, action: 'clearNowPlaying' };
		} catch (err) {
			return fail(400, { error: (err as Error).message, action: 'clearNowPlaying' });
		}
	}
};
