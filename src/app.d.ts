import type { SessionUser } from '$lib/types';

declare global {
	namespace App {
		// interface Error {}
		interface Locals {
			user: SessionUser | null;
			sessionTokenHash: string | null;
		}
		interface PageData {
			seo?: import('$lib/seo').SeoData;
		}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
