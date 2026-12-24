#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Rebuilds README.md and data/ from one source, so the files can't drift apart.
//
//   node generate.mjs              read the site's data file (inside the Tool Index repo)
//   node generate.mjs --from-site  read the CSV the live site serves (the published repo)
//   node generate.mjs --check      change nothing, fail if any file is out of date
//
// No dependencies. Writes nothing unless every row passes the checks.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PAGE = 'https://toolindex.net/launch-directories';
export const CSV_URL = `${PAGE}/csv`;
export const SERVICE = 'https://toolindex.net/services/distribution';
const HERE = dirname(fileURLToPath(import.meta.url));
const SITE_DATA = join(HERE, '../../src/lib/data/launch-directories/directories.json');
const MIN_ROWS = 100;
const KEEP_SHARE = 0.8;

const HEAD = ['Site', 'Home page', 'Type', 'Free plan', 'Link back', 'Lowest paid price', 'Link type seen', 'Submit page', 'Page read', 'Note', 'Checked on'];
const FREE = { yes: 'Yes', no: 'Paid only' };
const LINK_BACK = { yes: 'Needed', no: 'Not needed', 'for dofollow only': 'For a followed link only', 'n/a': '' };
const sentence = (v) => v.charAt(0).toUpperCase() + v.slice(1);
const freeLabel = (r) => FREE[r.free] ?? sentence(r.free);
const linkBackLabel = (r) => LINK_BACK[r.linkBack] ?? sentence(r.linkBack);
const reverse = (map, label) => Object.keys(map).find((key) => map[key] === label) ?? label.charAt(0).toLowerCase() + label.slice(1);

function csvCell(value) {
	const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
	return `"${safe.replaceAll('"', '""')}"`;
}

export function toCsv(rows, checkedOn) {
	const body = rows.map((r) => [r.name, r.url, r.kind, freeLabel(r), linkBackLabel(r), r.paid, r.link, r.submitUrl ?? '', r.source, r.note, checkedOn]);
	return [HEAD, ...body].map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** The site's CSV back into the site's rows. */
export function fromCsv(text) {
	const lines = [];
	let line = [];
	let value = '';
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c !== '"') value += c;
			else if (text[i + 1] === '"') value += text[++i];
			else quoted = false;
		} else if (c === '"') quoted = true;
		else if (c === ',') (line.push(value), (value = ''));
		else if (c === '\n') (line.push(value), lines.push(line), (line = []), (value = ''));
		else if (c !== '\r') value += c;
	}
	if (quoted) throw new Error('the CSV ends inside a quoted cell');
	if (value || line.length) lines.push([...line, value]);
	const [head, ...body] = lines;
	if (!head || head.join('|') !== HEAD.join('|')) throw new Error('the CSV columns are not the expected ones');
	if (body.some((cells) => cells.length !== HEAD.length)) throw new Error('a CSV row has the wrong number of cells');
	const sites = body.map((cells) => {
		const [name, url, kind, free, linkBack, paid, link, submit, source, note] = cells.map((c) => c.replace(/^'(?=[=+\-@])/, ''));
		return { name, url, submitUrl: submit || null, kind, free: reverse(FREE, free), linkBack: reverse(LINK_BACK, linkBack), paid, link, source, note };
	});
	const dates = new Set(body.map((cells) => cells[HEAD.length - 1]));
	if (dates.size !== 1) throw new Error('the CSV rows carry different check dates');
	return { checkedOn: [...dates][0], sites };
}

export function validate({ checkedOn, sites }, previous = 0) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(checkedOn)) throw new Error(`bad check date: ${checkedOn}`);
	const floor = Math.max(MIN_ROWS, Math.ceil(previous * KEEP_SHARE));
	if (sites.length < floor) throw new Error(`only ${sites.length} rows, expected at least ${floor}`);
	for (const r of sites) {
		if (!r.name) throw new Error('a row has no name');
		for (const url of [r.url, r.source, r.submitUrl]) {
			if (url && !/^https?:\/\/[^\s]+$/i.test(url)) throw new Error(`${r.name}: not a web address: ${url}`);
		}
		if (!r.url) throw new Error(`${r.name}: no home page`);
	}
}

/** Text safe inside one Markdown table cell: no new columns, rows, links or HTML. */
export function escapeCell(value) {
	return String(value)
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/[\\`*_[\]|~@]/g, '\\$&');
}

const escapeUrl = (url) => url.replace(/[()<>|\\\s]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`);
const linkTo = (text, url) => `[${escapeCell(text)}](${escapeUrl(url)})`;

/** The first US dollar amount of a one-off price, or null. Same rule as the site. */
function oneOffDollars(paid) {
	if (/\/(week|month|year)|per (week|month|year)/i.test(paid)) return null;
	const match = /^\$(\d+(?:\.\d+)?)/.exec(paid);
	return match ? Number(match[1]) : null;
}

export function facts(rows) {
	const count = (test) => rows.filter(test).length;
	const prices = rows.map((r) => oneOffDollars(r.paid)).filter((p) => p !== null).sort((a, b) => a - b);
	return {
		total: rows.length,
		free: count((r) => r.free === 'yes'),
		freeLinkBack: count((r) => r.free === 'yes' && r.linkBack === 'yes'),
		freeFollowedOnly: count((r) => r.free === 'yes' && r.linkBack === 'for dofollow only'),
		paidOnly: count((r) => r.free === 'no'),
		dofollow: count((r) => r.link === 'dofollow'),
		nofollow: count((r) => r.link === 'nofollow'),
		varies: count((r) => r.link === 'varies'),
		priced: prices.length,
		middlePrice: prices[Math.floor((prices.length - 1) / 2)] ?? 0
	};
}

const longDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const byName = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase(), 'en');

export function toReadme({ checkedOn, sites }) {
	const f = facts(sites);
	const groups = [...new Set(sites.map((r) => r.kind))]
		.map((kind) => ({ kind, rows: sites.filter((r) => r.kind === kind).sort(byName) }))
		.sort((a, b) => b.rows.length - a.rows.length || a.kind.localeCompare(b.kind, 'en'));
	const anchor = (g) => `${g.kind} ${g.rows.length}`.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-');
	const table = (rows) =>
		[
			'| Site | Free plan | Link back | Lowest paid price | Link seen | Submit |',
			'| --- | --- | --- | --- | --- | --- |',
			...rows.map((r) =>
				`| ${[
					linkTo(r.name, r.url),
					escapeCell(freeLabel(r)),
					escapeCell(linkBackLabel(r)),
					escapeCell(r.paid),
					escapeCell(r.link),
					r.submitUrl ? linkTo('Submit', r.submitUrl) : ''
				].join(' | ')} |`
			)
		].join('\n');

	return `<!-- Generated by generate.mjs. Don't edit this file by hand. -->
# Where to launch a product: ${f.total} launch sites and directories

Launch sites, AI directories, software directories and review sites, each checked against its own public pages on ${longDate(checkedOn)}.

Kevin Gabeci runs [Tool Index](https://toolindex.net), which keeps this list. Tool Index is one of the rows below, with the same columns as every other site and sorted by name like the rest.

Search and filter the same list at ${PAGE}

## In numbers

| | Sites |
| --- | --- |
| Checked | ${f.total} |
| Say they have a free plan | ${f.free} |
| Free plan asks for a link back | ${f.freeLinkBack} |
| Ask for a link back only for a followed link | ${f.freeFollowedOnly} |
| Paid only | ${f.paidOnly} |
| Followed (dofollow) link seen | ${f.dofollow} |
| Nofollow link seen | ${f.nofollow} |
| Link type varies | ${f.varies} |

${f.priced} sites show a one-off price in US dollars. The middle one is $${f.middlePrice}.

## How to read it

- **Not published** means the pages were read and gave no answer.
- **Could not check** means the site blocked the visit, needed JavaScript or wanted a login.
- **Link seen** is what a listing page on that site used on the day it was checked. It can change.
- The page each row was read from, and any note, are in the CSV and JSON.
- A listing doesn't promise traffic, rankings or sales.

## Lists

${groups.map((g) => `- [${escapeCell(sentence(g.kind))}, ${g.rows.length}](#${anchor(g)})`).join('\n')}

${groups.map((g) => `## ${escapeCell(sentence(g.kind))}, ${g.rows.length}\n\n${table(g.rows)}`).join('\n\n')}

## Files

- [data/launch-directories.csv](data/launch-directories.csv)
- [data/launch-directories.json](data/launch-directories.json)

## Corrections

If a row is wrong or out of date, see [CONTRIBUTING.md](CONTRIBUTING.md).

If you'd rather not fill in the forms yourself, Tool Index sells a [submission service](${SERVICE}) that does it for you. It's paid, and it's run by the same person as this list.

## Licence

The list and data are under [CC BY 4.0](LICENSE): use them anywhere, and credit "Tool Index" with a link to ${PAGE}. The script is under the [MIT licence](LICENSE-CODE).
`;
}

export function build(data) {
	const { checkedOn, sites } = data;
	const json = { checkedOn, maintainedBy: 'Kevin Gabeci, Tool Index', source: PAGE, license: 'CC-BY-4.0', sites };
	return {
		'README.md': toReadme(data),
		'data/launch-directories.csv': toCsv(sites, checkedOn),
		'data/launch-directories.json': `${JSON.stringify(json, null, 2)}\n`
	};
}

function currentCount(dir) {
	const file = join(dir, 'data/launch-directories.json');
	return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).sites.length : 0;
}

export async function run({ args = [], dir = HERE, siteData = SITE_DATA, fetcher = fetch, log = console.log } = {}) {
	const fromSite = args.includes('--from-site');
	const check = args.includes('--check');
	let data;
	if (fromSite) {
		const response = await fetcher(CSV_URL, { headers: { 'User-Agent': 'launch-directories-sync' }, signal: AbortSignal.timeout(30_000) });
		if (!response.ok) throw new Error(`${CSV_URL} answered ${response.status}`);
		data = fromCsv(await response.text());
	} else {
		data = JSON.parse(readFileSync(siteData, 'utf8'));
	}
	validate(data, currentCount(dir));
	const changed = Object.entries(build(data)).filter(([name, text]) => {
		const file = join(dir, name);
		return !existsSync(file) || readFileSync(file, 'utf8') !== text;
	});
	if (!check) {
		for (const [name, text] of changed) {
			mkdirSync(dirname(join(dir, name)), { recursive: true });
			writeFileSync(join(dir, name), text);
		}
	}
	log(`open-data: ${data.sites.length} sites, checked ${data.checkedOn}, ${changed.length} files ${check ? 'out of date' : 'changed'}`);
	return { changed: changed.map(([name]) => name), ok: !check || changed.length === 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	run({ args: process.argv.slice(2) }).then(
		({ ok }) => process.exit(ok ? 0 : 1),
		(error) => {
			console.error(`open-data: stopped, nothing written: ${error.message}`);
			process.exit(1);
		}
	);
}
