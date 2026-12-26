import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCss, type AST } from 'svelte/compiler';

const sheet = parseCss(readFileSync(new URL('../src/app.css', import.meta.url), 'utf8'));

/** The page modelled here: `<div class="ah-panel ah-prose"><a class="ah-btn …">`. */
type El = { tag: string; classes: string[] };
const ANCESTORS: El[] = [
	{ tag: 'body', classes: [] },
	{ tag: 'div', classes: ['ah-panel', 'ah-prose'] }
];
type Specificity = [number, number, number];

/** Specificity if the element is matched, else null. Unknown selector parts count as no match. */
function matchCompound(el: El, parts: AST.CSS.SimpleSelector[]): Specificity | null {
	const total: Specificity = [0, 0, 0];
	for (const part of parts) {
		if (part.type === 'ClassSelector' && el.classes.includes(part.name)) total[1]++;
		else if (part.type === 'TypeSelector' && part.name === el.tag) total[2]++;
		else if (part.type === 'TypeSelector' && part.name === '*') continue;
		else if (
			part.type === 'PseudoClassSelector' &&
			['where', 'is', 'not'].includes(part.name) &&
			part.args
		) {
			const inner = part.args.children
				.map((selector) =>
					selector.children.length === 1 ? matchCompound(el, selector.children[0].selectors) : null
				)
				.filter((s) => s !== null);
			if (part.name === 'not' ? inner.length > 0 : inner.length === 0) return null;
			if (part.name === 'is') {
				const best = inner.sort(compare).at(-1)!;
				best.forEach((n, i) => (total[i] += n));
			}
		} else return null;
	}
	return total;
}

function compare(a: Specificity, b: Specificity): number {
	return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Matches descendant selectors only, which is all the button rules use. */
function matchSelector(el: El, selector: AST.CSS.ComplexSelector): Specificity | null {
	const compounds = [...selector.children];
	const last = compounds.pop()!;
	const total = matchCompound(el, last.selectors);
	if (!total) return null;
	let from = ANCESTORS.length - 1;
	let combinator = last.combinator?.name;
	for (const compound of compounds.reverse()) {
		if (combinator?.trim()) return null;
		let found: Specificity | null = null;
		while (from >= 0 && !found) found = matchCompound(ANCESTORS[from--], compound.selectors);
		if (!found) return null;
		found.forEach((n, i) => (total[i] += n));
		combinator = compound.combinator?.name;
	}
	return total;
}

function styleOf(el: El): Record<string, string> {
	const winners: Record<string, { specificity: Specificity; value: string }> = {};
	for (const rule of sheet.children) {
		if (rule.type !== 'Rule') continue;
		const specificity = rule.prelude.children
			.map((selector) => matchSelector(el, selector))
			.filter((s) => s !== null)
			.sort(compare)
			.at(-1);
		if (!specificity) continue;
		for (const declaration of rule.block.children) {
			if (declaration.type !== 'Declaration') continue;
			const current = winners[declaration.property];
			if (!current || compare(specificity, current.specificity) >= 0) {
				winners[declaration.property] = { specificity, value: declaration.value };
			}
		}
	}
	return Object.fromEntries(Object.entries(winners).map(([k, v]) => [k, v.value]));
}

const variables = new Map<string, string>();
for (const rule of sheet.children) {
	if (rule.type !== 'Rule') continue;
	for (const declaration of rule.block.children) {
		if (declaration.type === 'Declaration' && declaration.property.startsWith('--')) {
			variables.set(declaration.property, declaration.value);
		}
	}
}

function luminance(color: string): number {
	const name = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
	const hex = /^#([0-9a-f]{6})$/i.exec(name ? (variables.get(name) ?? '') : color)?.[1];
	if (!hex) throw new Error(`Cannot read the colour ${color}`);
	const [r, g, b] = [0, 2, 4].map((i) => {
		const c = parseInt(hex.slice(i, i + 2), 16) / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
	const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (light + 0.05) / (dark + 0.05);
}

describe('button contrast inside a text block', () => {
	it.each(['ah-btn', 'ah-btn sm', 'ah-btn on', 'ah-btn ghost'])('%s is readable', (classes) => {
		const style = styleOf({ tag: 'a', classes: classes.split(' ') });
		const background = style.background === 'transparent' ? 'var(--panel)' : style.background;
		expect(contrast(style.color, background)).toBeGreaterThanOrEqual(4.5);
	});

	it('keeps the dark button text and the orange link text', () => {
		expect(styleOf({ tag: 'a', classes: ['ah-btn'] }).color).toBe('var(--ink)');
		expect(styleOf({ tag: 'a', classes: [] }).color).toBe('var(--orange)');
	});
});
