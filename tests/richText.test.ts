import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import RichText from '../src/lib/components/RichText.svelte';
import { parseBlink } from '../src/lib/richText';
import { createDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { getProfileByHandle, getWall, updateProfile, updateWall } from '../src/lib/server/social';

describe('safe <blink> rich text', () => {
	it('parses only explicit allowed blink tag pairs', async () => {
		expect(parseBlink('plain text')).toEqual([{ type: 'text', text: 'plain text' }]);
		expect(parseBlink('<blink>retro</blink>')).toEqual([{ type: 'blink', text: 'retro' }]);
		expect(parseBlink('a <blink>b</blink> c')).toEqual([
			{ type: 'text', text: 'a ' },
			{ type: 'blink', text: 'b' },
			{ type: 'text', text: ' c' }
		]);
		expect(parseBlink('a <BLINK>b</BLINK> c')).toEqual([
			{ type: 'text', text: 'a ' },
			{ type: 'blink', text: 'b' },
			{ type: 'text', text: ' c' }
		]);
		// nested and unmatched tags stay safe
		expect(parseBlink('<blink>a<blink>b</blink>c</blink>')).toEqual([
			{ type: 'blink', text: 'abc' }
		]);
		expect(parseBlink('<blink>unclosed')).toEqual([{ type: 'text', text: '<blink>unclosed' }]);
		expect(parseBlink('</blink>')).toEqual([{ type: 'text', text: '</blink>' }]);
		expect(parseBlink(null)).toEqual([]);
	});

	it('escapes raw HTML, scripts and event-handler attributes', async () => {
		const evil = [
			'<script>alert(1)</script>',
			'<img src=x onerror=alert(1)>',
			'<blink onclick="alert(1)">x</blink>',
			'<blink class="evil">y</blink>',
			'<span onmouseover=alert(1)>hover</span>',
			'<a href="javascript:alert(1)">link</a>'
		].join(' ');
		const segments = parseBlink(evil);
		expect(segments.every((s) => s.type === 'text')).toBe(true);
		const { body } = render(RichText, { props: { text: evil } });
		expect(body).not.toMatch(/<(script|img|a|span|blink)\b/i);
		expect(body).not.toContain('ah-blink');
		expect(body).not.toMatch(/<[^>]*(onclick|onerror|onmouseover|javascript:)/i);
		expect(body).toContain('&lt;script>alert(1)&lt;/script>');
		expect(body).toContain('&lt;blink onclick=');
		expect(body).toContain('&lt;img src=x onerror=alert(1)>');
	});

	it('renders allowed blink content as escaped text in a styled span', async () => {
		const { body } = render(RichText, {
			props: { text: 'hello <blink>retro <script>alert(1)</script></blink> world' }
		});
		expect(body).toContain('hello ');
		expect(body).toContain('<span class="ah-blink">retro &lt;script>alert(1)&lt;/script></span>');
		expect(body).toContain(' world');
		expect(body).not.toMatch(/<script/i);
	});

	it('stores blink markup in profile customization and shared wall revisions', async () => {
		const db = await createDb(':memory:');
		await seedDemo(db);
		await updateProfile(db, 'u_nora', {
			display_name: 'Nora',
			bio: 'Night mode <blink>online</blink> <script>alert(1)</script>',
			location: 'ams',
			mood: '<blink>wired</blink>',
			profile_song_title: 'Low Signal',
			profile_song_artist: 'Juno Frame',
			profile_song_url: '',
			banner_theme: 'ember',
			avatar_color: '#ff693c',
			interests: 'tapes'
		});
		const profile = (await getProfileByHandle(db, 'nora'))!;
		expect(profile.bio).toContain('<blink>online</blink>');
		const updated = await updateWall(
			db,
			'u_nora',
			'u_nora',
			'Wall <blink>flash</blink> <img src=x onerror=alert(1)>'
		);
		expect(updated?.body).toContain('<blink>flash</blink>');
		const wall = await getWall(db, 'u_nora', 'u_nora');
		expect(wall.text).toBe('Wall <blink>flash</blink> <img src=x onerror=alert(1)>');
		// renderer escapes the dangerous image while still styling blink
		const { body } = render(RichText, { props: { text: wall.text } });
		expect(body).toContain('<span class="ah-blink">flash</span>');
		expect(body).not.toContain('<img');
	});
});
