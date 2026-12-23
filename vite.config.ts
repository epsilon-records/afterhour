import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [sveltekit()],
	test: {
		include: ['src/**/*.test.ts', 'tests/**/*.test.ts', 'packages/**/*.test.mjs'],
		environment: 'node',
		testTimeout: 30000,
		hookTimeout: 30000
	}
});
