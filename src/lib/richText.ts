export interface RichTextSegment {
	type: 'text' | 'blink';
	text: string;
}

/**
 * Parse the single allowed retro tag pair <blink>...</blink>.
 * All other markup (including tags with attributes, <script>, event handlers)
 * is returned as plain text segments so the Svelte renderer escapes it.
 */
export function parseBlink(input: unknown): RichTextSegment[] {
	const text = typeof input === 'string' ? input : '';
	if (!text) return [];
	const re = /<(\/?)blink>/gi;
	const tokens: { kind: 'text' | 'open' | 'close'; text: string }[] = [];
	let cursor = 0;
	let match: RegExpExecArray | null;
	while ((match = re.exec(text))) {
		if (match.index > cursor) {
			tokens.push({ kind: 'text', text: text.slice(cursor, match.index) });
		}
		tokens.push({
			kind: match[1] === '/' ? 'close' : 'open',
			text: match[0]
		});
		cursor = match.index + match[0].length;
	}
	if (cursor < text.length) tokens.push({ kind: 'text', text: text.slice(cursor) });

	// Pair matching open/close tags; unmatched tags remain literal text.
	const stack: number[] = [];
	const matched = new Set<number>();
	tokens.forEach((token, index) => {
		if (token.kind === 'open') {
			stack.push(index);
		} else if (token.kind === 'close') {
			const openIndex = stack.pop();
			if (openIndex !== undefined) {
				matched.add(openIndex);
				matched.add(index);
			}
		}
	});

	const segments: RichTextSegment[] = [];
	let active = 0;
	const push = (type: RichTextSegment['type'], value: string) => {
		if (!value) return;
		const last = segments[segments.length - 1];
		if (last && last.type === type) last.text += value;
		else segments.push({ type, text: value });
	};
	tokens.forEach((token, index) => {
		if (token.kind === 'text') {
			push(active > 0 ? 'blink' : 'text', token.text);
			return;
		}
		if (!matched.has(index)) {
			push(active > 0 ? 'blink' : 'text', token.text);
			return;
		}
		if (token.kind === 'open') active++;
		else active = Math.max(0, active - 1);
	});
	return segments;
}
