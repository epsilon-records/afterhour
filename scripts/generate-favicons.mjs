// Generates the Afterhour favicon assets in static/ from one geometric mark.
// Usage: node scripts/generate-favicons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

const ORANGE = [0xff, 0x69, 0x3c];
const INK = [0x10, 0x10, 0x10];
const SKEW = Math.tan((-11 * Math.PI) / 180);

// Unskewed polygons (64x64 coordinate space) for a bold geometric "A".
const POLYGONS = [
	[
		[26, 10],
		[34, 10],
		[22, 54],
		[10, 54]
	],
	[
		[30, 10],
		[38, 10],
		[54, 54],
		[42, 54]
	],
	[
		[17, 36],
		[47, 36],
		[47, 44],
		[17, 44]
	]
];

function skewPoint([x, y]) {
	return [x + (y - 32) * SKEW, y];
}

const SKEWED = POLYGONS.map((poly) => poly.map(skewPoint));

function insidePolygon(x, y, poly) {
	let inside = false;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const [xi, yi] = poly[i];
		const [xj, yj] = poly[j];
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
			inside = !inside;
		}
	}
	return inside;
}

function inMark(x, y) {
	return SKEWED.some((poly) => insidePolygon(x, y, poly));
}

function renderRgba(size) {
	const data = Buffer.alloc(size * size * 4);
	const samples = 4;
	for (let py = 0; py < size; py++) {
		for (let px = 0; px < size; px++) {
			let markCount = 0;
			for (let sy = 0; sy < samples; sy++) {
				for (let sx = 0; sx < samples; sx++) {
					const x = ((px + (sx + 0.5) / samples) / size) * 64;
					const y = ((py + (sy + 0.5) / samples) / size) * 64;
					if (inMark(x, y)) markCount++;
				}
			}
			const coverage = markCount / (samples * samples);
			const idx = (py * size + px) * 4;
			for (let c = 0; c < 3; c++) {
				data[idx + c] = Math.round(ORANGE[c] + (INK[c] - ORANGE[c]) * coverage);
			}
			data[idx + 3] = 255;
		}
	}
	return data;
}

function crc32(buf) {
	let c;
	const table =
		crc32.table ||
		(crc32.table = (() => {
			const t = new Uint32Array(256);
			for (let n = 0; n < 256; n++) {
				c = n;
				for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
				t[n] = c >>> 0;
			}
			return t;
		})());
	let crc = 0xffffffff;
	for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const typeBuf = Buffer.from(type, 'ascii');
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
	return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(size, rgba) {
	const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(size, 0);
	ihdr.writeUInt32BE(size, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	const raw = Buffer.alloc(size * (size * 4 + 1));
	for (let y = 0; y < size; y++) {
		const rowStart = y * (size * 4 + 1);
		raw[rowStart] = 0; // filter: none
		rgba.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
	}
	return Buffer.concat([
		signature,
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(raw, { level: 9 })),
		chunk('IEND', Buffer.alloc(0))
	]);
}

function makeSvg() {
	const polygons = SKEWED.map(
		(poly) =>
			`\t\t<polygon points="${poly.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ')}" />`
	).join('\n');
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Afterhour">
	<rect width="64" height="64" fill="#ff693c" />
	<g fill="#101010">
${polygons}
	</g>
</svg>
`;
}

function encodeIco(images) {
	// images: [{ size, png }]
	const header = Buffer.alloc(6);
	header.writeUInt16LE(0, 0);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(images.length, 4);
	const entries = [];
	let offset = 6 + images.length * 16;
	for (const { size, png } of images) {
		const entry = Buffer.alloc(16);
		entry[0] = size >= 256 ? 0 : size;
		entry[1] = size >= 256 ? 0 : size;
		entry[2] = 0;
		entry[3] = 0;
		entry.writeUInt16LE(1, 4);
		entry.writeUInt16LE(32, 6);
		entry.writeUInt32LE(png.length, 8);
		entry.writeUInt32LE(offset, 12);
		entries.push(entry);
		offset += png.length;
	}
	return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

const outDir = new URL('../static/', import.meta.url);
mkdirSync(outDir, { recursive: true });

const pngs = new Map();
for (const size of [16, 32, 48, 180, 192, 512]) {
	pngs.set(size, encodePng(size, renderRgba(size)));
}

writeFileSync(new URL('favicon.svg', outDir), makeSvg());
writeFileSync(new URL('favicon-32x32.png', outDir), pngs.get(32));
writeFileSync(new URL('favicon-192x192.png', outDir), pngs.get(192));
writeFileSync(new URL('favicon-512x512.png', outDir), pngs.get(512));
writeFileSync(new URL('apple-touch-icon.png', outDir), pngs.get(180));
writeFileSync(
	new URL('favicon.ico', outDir),
	encodeIco([
		{ size: 16, png: pngs.get(16) },
		{ size: 32, png: pngs.get(32) },
		{ size: 48, png: pngs.get(48) }
	])
);
console.log('Wrote favicon assets to static/');
