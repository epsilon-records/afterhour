#!/usr/bin/env node
import readline from 'node:readline';
import { AfterhourHttpClient } from './client.mjs';
import { handleJsonRpc } from './tools.mjs';

const client = new AfterhourHttpClient();

const rl = readline.createInterface({
	input: process.stdin,
	crlfDelay: Infinity
});

rl.on('line', async (line) => {
	const trimmed = line.trim();
	if (!trimmed) return;
	let message;
	try {
		message = JSON.parse(trimmed);
	} catch {
		process.stdout.write(
			JSON.stringify({
				jsonrpc: '2.0',
				id: null,
				error: { code: -32700, message: 'Parse error' }
			}) + '\n'
		);
		return;
	}
	const response = await handleJsonRpc(message, client);
	if (response !== null) {
		process.stdout.write(JSON.stringify(response) + '\n');
	}
});
