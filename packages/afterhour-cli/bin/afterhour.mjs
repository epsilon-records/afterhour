#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

if (Number(process.versions.node.split('.')[0]) < 22) {
	console.error(`Error: afterhour needs Node.js 22 or newer. This is ${process.version}.`);
	process.exit(1);
}

runCli().catch((err) => {
	console.error(`Error: ${err?.message ?? err}`);
	process.exit(1);
});
