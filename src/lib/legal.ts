import termsMarkdown from './legal/terms.md?raw';
import privacyMarkdown from './legal/privacy.md?raw';

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function renderInline(raw: string): string {
	let text = escapeHtml(raw);

	const tokens: string[] = [];
	const stash = (html: string): string => {
		tokens.push(html);
		return `\uE000${tokens.length - 1}\uE001`;
	};

	// Inline code spans are kept literal so their contents are never linkified or bolded.
	text = text.replace(/`([^`]+)`/g, (_match, code: string) => stash(`<code>${code}</code>`));

	// Markdown links with local, https or mailto targets.
	text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label: string, href: string) =>
		stash(`<a href="${href}">${renderInline(label)}</a>`)
	);

	// Link plain email addresses (all legal contact details use them).
	text = text.replace(
		/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
		(email) => `<a href="mailto:${email}">${email}</a>`
	);

	// Bold emphasis.
	text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

	return text.replace(/\uE000(\d+)\uE001/g, (_match, index: string) => tokens[Number(index)]);
}

/**
 * Small, dependency-free Markdown renderer for the approved legal drafts.
 * Supports headings, paragraphs, unordered lists, bold, inline code, links and email links.
 */
export function renderMarkdown(markdown: string): string {
	const lines = markdown.replace(/\r\n/g, '\n').split('\n');
	const blocks: string[] = [];
	let index = 0;

	while (index < lines.length) {
		const line = lines[index];

		if (!line.trim()) {
			index += 1;
			continue;
		}

		const heading = line.match(/^(#{1,6})\s+(.*)$/);
		if (heading) {
			const level = heading[1].length;
			blocks.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`);
			index += 1;
			continue;
		}

		if (/^-\s+/.test(line)) {
			const items: string[] = [];
			while (index < lines.length && /^-\s+/.test(lines[index])) {
				items.push(`<li>${renderInline(lines[index].replace(/^-\s+/, '').trim())}</li>`);
				index += 1;
			}
			blocks.push(`<ul>${items.join('')}</ul>`);
			continue;
		}

		const paragraph: string[] = [];
		while (index < lines.length) {
			const current = lines[index];
			if (!current.trim() || /^#{1,6}\s+/.test(current) || /^-\s+/.test(current)) break;
			paragraph.push(renderInline(current.trim()));
			index += 1;
		}
		blocks.push(`<p>${paragraph.join('<br />')}</p>`);
	}

	return blocks.join('\n');
}

export const TERMS_MARKDOWN = termsMarkdown;
export const PRIVACY_MARKDOWN = privacyMarkdown;
export const TERMS_HTML = renderMarkdown(termsMarkdown);
export const PRIVACY_HTML = renderMarkdown(privacyMarkdown);
