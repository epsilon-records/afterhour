/** Structure of the public /how-it-works page. The texts are in src/lib/server/howItWorks. */
export type Block =
	| string
	| { list: string[] }
	| { table: { caption: string; head: string[]; rows: string[][] } }
	| { example: { title: string; blocks: Exclude<Block, { example: unknown }>[] } };

export interface Section {
	id: string;
	title: string;
	blocks: Block[];
}

export interface Part {
	id: string;
	title: string;
	sections: Section[];
}

export interface HowItWorksPage {
	title: string;
	description: string;
	intro: string[];
	contents: string;
	parts: Part[];
	source: { title: string; text: string; code: string; signal: string; forYou: string };
}
