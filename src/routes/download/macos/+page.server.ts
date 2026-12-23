import type { PageServerLoad } from './$types';
import {
	MACOS_APP_VERSION,
	MACOS_DOWNLOAD_FILENAME,
	MACOS_DOWNLOAD_URL,
	isMacosDownloadAvailable
} from '$lib/server/downloads';
import { breadcrumbStructuredData, pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ url }) => {
	const available = isMacosDownloadAvailable();
	return {
		seo: pageSeo({
			title: 'Download Afterhour for macOS',
			description:
				'Download the native Afterhour macOS app: a small Rust + AppKit + WKWebView shell with native menus, persistent Clerk login, downloads, uploads and afterhour:// deep links. No Electron, no Tauri.',
			path: '/download/macos',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Download for macOS', path: '/download/macos' }
				])
			]
		}),
		available,
		version: MACOS_APP_VERSION,
		filename: MACOS_DOWNLOAD_FILENAME,
		downloadUrl: available ? MACOS_DOWNLOAD_URL : null,
		sourceUrl: 'https://github.com/epsilon-records/afterhour/tree/main/desktop/macos'
	};
};
