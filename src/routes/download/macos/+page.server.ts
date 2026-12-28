import type { PageServerLoad } from './$types';
import { latestMacosDownload } from '$lib/server/downloads';
import { breadcrumbStructuredData, pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ url }) => {
	return {
		seo: pageSeo({
			title: 'Download Afterhour for macOS',
			description:
				'Download the native Afterhour app for Macs with Apple Silicon: a small Rust + AppKit + WKWebView shell with native menus, persistent Clerk login, downloads, uploads and afterhour:// deep links. No Electron, no Tauri.',
			path: '/download/macos',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Download for macOS', path: '/download/macos' }
				])
			]
		}),
		download: await latestMacosDownload(),
		sourceUrl: 'https://github.com/epsilon-records/afterhour/tree/main/desktop/macos'
	};
};
