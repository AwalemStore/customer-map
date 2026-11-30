// validate-report.mjs — run after the data scripts and BEFORE commit/deploy.
// Exits with code 1 if the report would be broken, so a bad update never reaches the live site.
//
// Usage: node scripts/validate-report.mjs [--fix]
//   --fix  also collapses runs of blank lines (formatting only)

import vm from 'vm';
import { readReport, writeReport, readConst, normalizeBlankLines, MARKERS, riyadhParts } from './lib/common.mjs';

const fix = process.argv.includes('--fix');
let html = readReport();
if (fix) { const n = normalizeBlankLines(html); if (n !== html) { writeReport(n); html = n; console.log('• normalized blank lines'); } }

const errors = [], warnings = [];
const lines = html.split('\n');

// 1. every inline script must compile (a single syntax error blanks the whole page)
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (scripts.length < 2) errors.push(`expected the data script and the app script, found ${scripts.length} inline scripts`);
scripts.forEach((s, i) => { try { new vm.Script(s, { filename: `inline-${i}.js` }); } catch (e) { errors.push(`inline script #${i} does not compile: ${e.message}`); } });

// 2. data constants: present exactly once and valid JSON
const REQUIRED = ['LAST_UPDATED', 'PAFTAH_DATA', 'invoices'];
const OPTIONAL = ['INVENTORY_DATA', 'WEEKDAY_STATS', 'WEEKLY_REPORT', 'MONTHLY_REPORT', 'FULL_AUDIT', 'EXPENSES_DATA', 'AGING_DATA', 'QUARTER_TAXES', 'DAILY_SUMMARY', 'Q1_RETURNS_DATA', 'CUSTOMER_ANALYTICS', 'Q2_TAX_DATA'];
for (const name of [...REQUIRED, ...OPTIONAL]) {
  const count = lines.filter((l) => l.startsWith(`const ${name} = `)).length;
  if (count === 0) { (REQUIRED.includes(name) ? errors : warnings).push(`${name} is missing`); continue; }
  if (count > 1) { errors.push(`${name} is defined ${count} times`); continue; }
  if (readConst(html, name) === null) errors.push(`${name} is not valid JSON`);
}
if (lines.filter((l) => l.startsWith('PAFTAH_DATA.monthly = ')).length !== 1) errors.push('PAFTAH_DATA.monthly line missing or duplicated');

// 3. sanity of the core data
const pd = readConst(html, 'PAFTAH_DATA');
if (pd && (!Array.isArray(pd.customers) || pd.customers.length === 0)) errors.push('PAFTAH_DATA.customers is empty');
const inv = readConst(html, 'invoices');
if (inv && (!Array.isArray(inv) || inv.length === 0)) errors.push('invoices list is empty');
const monthlyLine = lines.find((l) => l.startsWith('PAFTAH_DATA.monthly = '));
if (monthlyLine) {
  try {
    const monthly = JSON.parse(monthlyLine.slice('PAFTAH_DATA.monthly = '.length).replace(/;\s*$/, ''));
    if (!monthly.some((m) => m.isTotal)) errors.push('PAFTAH_DATA.monthly has no total row');
  } catch (e) { errors.push('PAFTAH_DATA.monthly is not valid JSON'); }
}

// 4. markers the update scripts insert before — each exactly once
for (const [key, marker] of Object.entries(MARKERS)) {
  const n = html.split(marker).length - 1;
  if (n !== 1) errors.push(`marker ${key} ("${marker}") found ${n} times (expected 1)`);
}

// 5. injection / corruption guards
const dataStart = html.indexOf('<script id="paftah-data">');
const dataEnd = html.indexOf('</script>', dataStart);
if (dataStart < 0) errors.push('data block <script id="paftah-data"> not found');
else {
  const block = html.slice(dataStart + '<script id="paftah-data">'.length, dataEnd);
  if (/<\/script|<!--/i.test(block)) errors.push('data block contains "</script" or "<!--" (would break out of the script element)');
  if (/[\u2028\u2029]/.test(block)) errors.push('data block contains raw U+2028/U+2029 characters');
}
const outsideData = dataStart < 0 ? html : html.slice(0, dataStart) + html.slice(dataEnd);
if (/(\d{1,3},\d{3}\.){3,}/.test(outsideData)) errors.push('runaway repeated number text detected in markup/code (e.g. "42,700.42,700.…")');
if (html.length > 5 * 1024 * 1024) errors.push(`report is unexpectedly large (${(html.length / 1048576).toFixed(1)} MB)`);

// 6. freshness (warning only)
const lu = readConst(html, 'LAST_UPDATED');
if (typeof lu === 'string') {
  const age = Math.round((Date.parse(riyadhParts().ymd) - Date.parse(lu.slice(0, 10))) / 86400000);
  if (age > 2) warnings.push(`LAST_UPDATED is ${age} days old (${lu})`);
}

warnings.forEach((w) => console.log('::warning::' + w));
if (errors.length) {
  errors.forEach((e) => console.log('::error::' + e));
  console.error(`✗ Report validation failed (${errors.length} problem${errors.length > 1 ? 's' : ''}) — not safe to commit or deploy.`);
  process.exit(1);
}
console.log(`✓ Report valid (${scripts.length} inline scripts, ${(html.length / 1024).toFixed(0)} KB${warnings.length ? `, ${warnings.length} warning(s)` : ''})`);
