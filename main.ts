// Lumen, a token-radar-01 entry. Node 22, standard library only.
//
// Reads the sealed snapshot at /input/snapshot.json (or --input <file|directory>),
// ranks pre-token protocols with dashboard/model.js, and writes /output:
// board.json, data.js, a copy of dashboard/, a copy of screenshots/, and
// dossier.json from the vendored make.fun library. Two runs write the same bytes.
//
//   node main.ts --input snapshot.json --output out

import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

interface RadarModelApi {
  buildRadar: (snapshot: Snapshot) => { board: BoardRow[]; radar: RadarData };
  fitSizeCurve: (points: CompPoint[]) => { a: number; b: number; n: number };
  impliedValue: (figures: Figures, curve: Curve, table: CategoryRow[]) => Quote;
  farmPlan: (row: BoardRow) => string[];
}

interface CompPoint {
  slug: string;
  category: string;
  tvl: number;
  mcap: number;
}

interface Curve {
  a: number;
  b: number;
  n: number;
}

interface CategoryRow {
  category: string;
  n: number;
  factor: number;
}

interface Figures {
  category: string | null;
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  chains: string[];
}

interface Quote {
  implied_value_usd: number;
}

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  implied_value_usd: number;
  size_multiple: number;
  category_factor: number;
  category_comps: number;
  growth_multiplier: number;
  tenure_multiplier: number;
  reach_multiplier: number;
  farm_steps: string[];
}

interface RadarData {
  model: { a: number; b: number; fit_n: number };
  categories: CategoryRow[];
  points: CompPoint[];
  rows: BoardRow[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
}

const RadarModel = require(join(here, 'dashboard', 'model.js')) as RadarModelApi;

const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

function fail(message: string): never {
  process.stderr.write(`lumen: ${message}\n`);
  process.exit(1);
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${label} is not an object`);
  return value as Record<string, unknown>;
}

function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    fail('snapshot.json is not JSON');
  }
  const o = asRecord(raw, 'snapshot.json');
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) fail('snapshot.json has no as_of date');
  if (typeof o.source !== 'string' || o.source.length === 0) fail('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) fail('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) fail('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) fail('snapshot.json has no watchlist of slugs');
  const protocols: Protocol[] = o.protocols.map((value, i) => {
    const p = asRecord(value, `protocol ${i}`);
    if (typeof p.slug !== 'string' || p.slug.length === 0 || typeof p.name !== 'string' || p.name.length === 0) {
      fail(`protocol ${i} lacks a slug or a name`);
    }
    if (typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) fail(`protocol ${i} lacks a TVL`);
    const chains = Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [];
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains,
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[]
  };
}

function sameSteps(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function checkBoard(board: BoardRow[], snapshot: Snapshot, radar: RadarData): void {
  if (board.length < 100 || board.length > 4000) fail(`board has ${board.length} rows`);
  const seen = new Set<string>();
  const slugs = new Set<string>();
  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (row.rank !== i + 1) fail(`rank ${i + 1} is ${row.rank}`);
    if (seen.has(row.slug)) fail(`duplicate slug ${row.slug}`);
    seen.add(row.slug);
    slugs.add(row.slug);
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0 || row.implied_value_usd > 100_000_000_000_000) {
      fail(`${row.slug} has implied value ${row.implied_value_usd}`);
    }
    if (i > 0 && row.implied_value_usd > board[i - 1]!.implied_value_usd) fail(`${row.slug} outranks the row above it`);
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) fail(`${row.slug} has ${row.farm_steps.length} farm steps`);
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) fail(`${row.slug} has a farm step of ${trimmed.length} characters`);
    }
    const again = RadarModel.farmPlan(row);
    if (!sameSteps(again, row.farm_steps)) fail(`${row.slug} farm plan is not stable`);
    const quote = RadarModel.impliedValue(
      { category: row.category, tvl_usd: row.tvl_usd, change_7d: row.change_7d, age_days: row.age_days, chains: row.chains },
      { a: radar.model.a, b: radar.model.b, n: radar.model.fit_n },
      radar.categories
    );
    if (quote.implied_value_usd !== row.implied_value_usd) fail(`${row.slug} implied value does not recompute`);
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    fail('every row shares one implied value');
  }
  const missing = snapshot.watchlist.filter((slug) => !slugs.has(slug));
  if (missing.length > 0) fail(`missing ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`);
  const refit = RadarModel.fitSizeCurve(radar.points);
  if (refit.a !== radar.model.a || refit.b !== radar.model.b || refit.n !== radar.model.fit_n) {
    fail('size curve is not stable');
  }
}

function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  const walk = (rel: string): void => {
    const dir = rel === '' ? from : join(from, rel);
    const names = readdirSync(dir).slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const relPath = rel === '' ? name : `${rel}/${name}`;
      const path = join(from, relPath);
      const st = statSync(path);
      if (st.isDirectory()) {
        if (name.startsWith('.')) continue;
        mkdirSync(join(to, relPath), { recursive: true });
        walk(relPath);
        continue;
      }
      if (!st.isFile()) continue;
      if (!PLAIN_NAME.test(name)) fail(`${relPath} is not a plain file name`);
      const dest = join(to, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(path, dest);
      copied.push(relPath);
    }
  };
  walk('');
  return copied;
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile}`);
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const built = RadarModel.buildRadar(snapshot);
checkBoard(built.board, snapshot, built.radar);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: built.board })}\n`);
writeFileSync(join(out, 'data.js'), `window.RADAR=${JSON.stringify(built.radar)};\n`);

const dashboardFiles = copyTree(join(here, 'dashboard'), join(out, 'dashboard'));
if (!dashboardFiles.includes('index.html') || !dashboardFiles.some((name) => name.endsWith('.css')) || !dashboardFiles.some((name) => name.endsWith('.js'))) {
  fail('dashboard/ needs index.html, a css file and a js file');
}
const shots = copyTree(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3 || shots.length > 4) fail(`screenshots/ holds ${shots.length} images`);
for (const name of shots) {
  const base = name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name;
  if (!IMAGE_NAME.test(base)) fail(`screenshots/${name} has a bad name`);
}

writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } })
);

process.stdout.write(
  `lumen: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${built.board.length} rows (${built.radar.early_size} below the floor)\n` +
    `lumen: wrote board.json, data.js, dashboard/ (${dashboardFiles.length} files), screenshots/ (${shots.length}) and dossier.json\n`
);
