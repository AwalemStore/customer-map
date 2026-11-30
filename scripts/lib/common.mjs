// Shared helpers for the report update scripts (Node 22, no dependencies).
//
// Why this exists: every script used to copy-paste its own Cognito login, hard-code the
// year 2026 and fixed month ranges, bucket dates in UTC, and splice JSON into the report
// with fragile regexes. All of that lives here now, in one tested place.

import net from 'node:net';
import { readFileSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPORT_PATH = join(REPO_ROOT, 'paftah-comprehensive-report.html');
export const API_BASE = 'https://platform.rewaatech.com/api';
export const TZ = 'Asia/Riyadh';
const COGNITO_ENDPOINT = 'https://cognito-idp.ap-south-1.amazonaws.com/';
const CLIENT_ID = '69s79l64n4bb9g2foper08r8uq';
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000; // Saudi Arabia has no daylight saving time

// Same fix as scripts/net-retry.mjs (also preloaded in CI): Node gives each server address only 250 ms
// to connect, which is too short for Rewaa's Cognito region from GitHub's runners.
net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

export const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

/** Markers inside the report's data block. Scripts insert their `const X = …;` line before one of these. */
export const MARKERS = {
  TAXES: '// ===== TAXES TAB',
  VIP: '// ===== VIP CUSTOMERS',
  Q1: '// ===== Q1 RETURNS',
  TAX: '// ===== TAX TAB',
};

// ---------------------------------------------------------------------------
// Dates & periods (always Asia/Riyadh)
// ---------------------------------------------------------------------------

/** "YYYY-MM-DD" of an instant (ISO string, Date or epoch ms) in Riyadh time. Returns '' for invalid input. */
export function riyadhDate(input) {
  if (input == null || input === '') return '';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + RIYADH_OFFSET_MS).toISOString().slice(0, 10);
}
/** { year, month (1-12), day, ymd } in Riyadh time. */
export function riyadhParts(input = new Date()) {
  const ymd = riyadhDate(input);
  return { year: +ymd.slice(0, 4), month: +ymd.slice(5, 7), day: +ymd.slice(8, 10), ymd };
}
/** ISO timestamp with +03:00 offset, e.g. for LAST_UPDATED. */
export function riyadhIso(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  return new Date(d.getTime() + RIYADH_OFFSET_MS).toISOString().replace('Z', '+03:00');
}
/** The year the report covers: REPORT_YEAR env var, otherwise the current Riyadh year. */
export function reportYear() {
  const env = parseInt(process.env.REPORT_YEAR || '', 10);
  return Number.isInteger(env) && env > 2000 ? env : riyadhParts().year;
}
/** Month numbers to include for `year`: 1..current month (or all 12 for a past year). */
export function reportMonths(year = reportYear()) {
  const now = riyadhParts();
  const last = year < now.year ? 12 : year > now.year ? 0 : now.month;
  return Array.from({ length: last }, (_, i) => i + 1);
}
/** UTC ISO range covering one calendar month in Riyadh time (end is inclusive, last millisecond). */
export function monthRange(year, month) {
  const start = new Date(Date.UTC(year, month - 1, 1) - RIYADH_OFFSET_MS);
  const end = new Date(Date.UTC(year, month, 1) - RIYADH_OFFSET_MS - 1);
  return { startDate: start.toISOString(), endDate: end.toISOString() };
}
/** UTC ISO range covering whole Riyadh days [fromYmd, toYmd] inclusive. */
export function dayRange(fromYmd, toYmd = fromYmd) {
  const [fy, fm, fd] = fromYmd.split('-').map(Number);
  const [ty, tm, td] = toYmd.split('-').map(Number);
  const start = new Date(Date.UTC(fy, fm - 1, fd) - RIYADH_OFFSET_MS);
  const end = new Date(Date.UTC(ty, tm - 1, td + 1) - RIYADH_OFFSET_MS - 1);
  return { startDate: start.toISOString(), endDate: end.toISOString() };
}
export function quarterOf(month) { return Math.ceil(month / 3); }
/** Quarters of `year` up to (and including) the current one: [{ key:'Q1', months:[1,2,3], name, period }, …]. */
export function reportQuarters(year = reportYear()) {
  const names = ['الربع الأول', 'الربع الثاني', 'الربع الثالث', 'الربع الرابع'];
  const months = reportMonths(year);
  const lastQ = months.length ? quarterOf(months[months.length - 1]) : 0;
  return Array.from({ length: lastQ }, (_, i) => {
    const m = [i * 3 + 1, i * 3 + 2, i * 3 + 3];
    return { key: 'Q' + (i + 1), months: m, name: names[i], period: `${AR_MONTHS[m[0] - 1]} - ${AR_MONTHS[m[2] - 1]} ${year}` };
  });
}
/** "1 يناير - 30 نوفمبر 2026"-style label from two YYYY-MM-DD dates. */
export function arPeriod(fromYmd, toYmd) {
  const f = (s) => `${+s.slice(8, 10)} ${AR_MONTHS[+s.slice(5, 7) - 1]}`;
  return `${f(fromYmd)} - ${f(toYmd)} ${toYmd.slice(0, 4)}`;
}
/** Saturday that starts the week containing `ymd` (weeks run Saturday → Friday). */
export function weekStartSaturday(ymd) {
  const d = new Date(ymd + 'T00:00:00Z');
  const back = (d.getUTCDay() + 1) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}
export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ---------------------------------------------------------------------------
// Rewaa API
// ---------------------------------------------------------------------------

export function requirePassword() {
  const pw = process.env.REWAA_PASSWORD;
  if (!pw) { console.error('ERROR: REWAA_PASSWORD env var is required'); process.exit(1); }
  return pw;
}
/** Cognito USER_PASSWORD_AUTH → idToken. Never logs the password or the token. */
export async function login() {
  const password = requirePassword();
  const username = process.env.REWAA_EMAIL || 'info@paftah.com';
  const res = await fetchWithRetry(COGNITO_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
    body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: CLIENT_ID, AuthParameters: { USERNAME: username, PASSWORD: password } }),
  });
  const data = await res.json().catch(() => ({}));
  const token = data?.AuthenticationResult?.IdToken;
  if (!token) throw new Error(`Cognito login failed (${res.status}): ${data?.__type || data?.message || 'no token'}`);
  return token;
}
async function fetchWithRetry(url, options = {}, { retries = 3, label = url } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(60_000) });
      if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt));
    }
  }
  throw new Error(`Request failed after ${retries + 1} attempts: ${label.split('?')[0]} — ${lastErr?.message}`);
}
/** GET an API path and return parsed JSON. Throws on any non-2xx response (no silent partial data). */
export async function apiGet(token, path) {
  const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
  const res = await fetchWithRetry(url, { headers: { accept: 'application/json', authorization: `Bearer ${token}` } }, { label: url });
  if (!res.ok) throw new Error(`API ${url.split('?')[0]} returned ${res.status}`);
  return res.json();
}
/**
 * Page through /enigma/invoices (newest first). Stops when a page is empty/short or when
 * `stopBefore` (a Date) is reached. Deduplicates by id/invoiceNumber. Throws on failure.
 */
export async function fetchAllInvoices(token, { stopBefore = null, maxPages = 400, limit = 50 } = {}) {
  const out = [];
  const seen = new Set();
  for (let page = 0, offset = 0; page < maxPages; page++, offset += limit) {
    const data = await apiGet(token, `/enigma/invoices?query=&limit=${limit}&offset=${offset}`);
    const rows = data?.data || [];
    let older = 0;
    for (const inv of rows) {
      const key = inv.id ?? inv.invoiceNumber;
      if (seen.has(key)) continue;
      seen.add(key);
      if (stopBefore && new Date(inv.completionDate || inv.date || inv.createdAt) < stopBefore) { older++; continue; }
      out.push(inv);
    }
    // Stop only when a whole page is older than the cutoff (the API order is not guaranteed to be strict).
    if (rows.length < limit || (stopBefore && rows.length > 0 && older === rows.length)) return out;
  }
  throw new Error(`fetchAllInvoices: exceeded ${maxPages} pages — refusing to return a truncated list`);
}
/** Page through /enigma/customers until all are fetched (no hidden cap). Throws on failure. */
export async function fetchAllCustomers(token, { limit = 50 } = {}) {
  const out = [];
  let total = null;
  for (let offset = 0; total === null || offset < total; offset += limit) {
    const data = await apiGet(token, `/enigma/customers?query=&limit=${limit}&offset=${offset}&customFields=[]`);
    const rows = data?.data || [];
    out.push(...rows);
    if (total === null) total = data?.meta?.total ?? null;
    if (rows.length < limit) break;
    if (total === null && offset > 100_000) throw new Error('fetchAllCustomers: no total and no end');
  }
  if (total !== null && out.length < total) throw new Error(`fetchAllCustomers: got ${out.length} of ${total}`);
  return out;
}
/** Normalised view of an invoice used by most scripts. Dates are Riyadh calendar dates. */
export function normInvoice(inv) {
  const ts = inv.completionDate || inv.date || inv.createdAt;
  const date = riyadhDate(ts);
  return {
    id: inv.id,
    num: inv.invoiceNumber || '',
    date,
    year: +date.slice(0, 4),
    month: +date.slice(5, 7),
    customer: String(inv.customerName || inv.customer?.name || '').trim().replace(/\s+/g, ' '),
    customerId: inv.customerId ?? inv.customer?.id ?? null,
    type: inv.isReturn || String(inv.invoiceNumber || '').startsWith('R') ? 'return' : 'sale',
    total: parseFloat(inv.total || 0) || 0,
    paid: parseFloat(inv.paidAmount || 0) || 0,
    pm: inv.paymentMethod || '',
  };
}

// ---------------------------------------------------------------------------
// Report HTML patching
// ---------------------------------------------------------------------------

/** JSON that can be embedded inside an inline <script> without closing it or breaking the parser. */
export function jsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
export function readReport() { return readFileSync(REPORT_PATH, 'utf8'); }
export function writeReport(html) { writeFileSync(REPORT_PATH, html, 'utf8'); }
function constLineRegex(name, flags = 'gm') {
  return new RegExp(`^[ \\t]*const ${name} = .*;[ \\t]*\\r?\\n`, flags);
}
/** Parse the JSON value of a single-line `const NAME = …;` in the report (null if absent/invalid). */
export function readConst(html, name) {
  const m = html.match(new RegExp(`^[ \\t]*const ${name} = (.*);[ \\t]*$`, 'm'));
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}
/**
 * Replace the single-line `const NAME = …;` in place, or insert it on the line before `marker`.
 * - never leaves duplicates (a duplicate const is a SyntaxError that blanks the whole page)
 * - never accumulates blank lines
 * - throws (instead of silently dropping the data) when neither the line nor the marker exists
 */
export function upsertConst(html, name, value, marker) {
  const line = `const ${name} = ${jsonForScript(value)};\n`;
  const existing = html.match(constLineRegex(name)) || [];
  if (existing.length === 1) return html.replace(constLineRegex(name), () => line);
  if (existing.length > 1) html = html.replace(constLineRegex(name), '');
  const idx = html.indexOf(marker);
  if (idx < 0) throw new Error(`upsertConst: marker "${marker}" not found — ${name} not written`);
  const lineStart = html.lastIndexOf('\n', idx) + 1;
  return html.slice(0, lineStart) + line + html.slice(lineStart);
}
/** Remove a `const NAME = …;` line entirely (used to retire datasets). */
export function removeConst(html, name) { return html.replace(constLineRegex(name), ''); }
/** Collapse runs of 3+ newlines (old scripts added one blank line per run). */
export function normalizeBlankLines(html) { return html.replace(/\n{3,}/g, '\n\n'); }
