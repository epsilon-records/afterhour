#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

runCli().catch((err) => {
	console.error(`Error: ${err?.message ?? err}`);
	process.exit(1);
});
