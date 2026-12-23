import type { SessionUser } from '$lib/types';
import type { Locale } from '$lib/i18n';

declare global {
	namespace App {
		// interface Error {}
		interface Locals {
			user: SessionUser | null;
			sessionTokenHash: string | null;
			locale: Locale;
			localeFromPath: boolean;
		}
		interface PageData {
			seo?: import('$lib/seo').SeoData;
		}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
