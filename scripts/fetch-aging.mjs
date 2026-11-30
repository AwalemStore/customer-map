// fetch-aging.mjs — AGING_DATA: every debtor with last/first purchase date, purchase count and an
// aging bucket measured against TODAY (Asia/Riyadh). Previously "today" was frozen at 2026-07-18 and the
// customer list was capped at 700, which put most debtors in the wrong bucket.
//
// Usage: REWAA_PASSWORD='…' node scripts/fetch-aging.mjs

import { readFileSync } from 'fs';
import { join } from 'path';
import { REPO_ROOT, MARKERS, login, fetchAllCustomers, fetchAllInvoices, normInvoice, reportYear, riyadhParts, readReport, writeReport, upsertConst, normalizeBlankLines, round2 } from './lib/common.mjs';

const BUCKETS = [
  { key: 'current', label: 'حديث (0-30 يوم)', color: '#10B981', max: 30 },
  { key: 'watch', label: 'مراقبة (31-60 يوم)', color: '#F59E0B', max: 60 },
  { key: 'aging', label: 'متقادم (61-90 يوم)', color: '#F97316', max: 90 },
  { key: 'old', label: 'قديم (91-180 يوم)', color: '#EF4444', max: 180 },
  { key: 'critical', label: 'حرج (+180 يوم)', color: '#DC2626', max: Infinity },
];
const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ');
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

async function main() {
  const year = reportYear();
  const today = riyadhParts().ymd;
  const token = await login();
  const customers = await fetchAllCustomers(token);
  // last purchases may be in the previous year, so look back one extra year
  const since = new Date(Date.UTC(year - 1, 0, 1) - 3 * 3600e3);
  const invoices = (await fetchAllInvoices(token, { stopBefore: since })).map(normInvoice);
  console.log(`Customers: ${customers.length} | invoices since ${year - 1}: ${invoices.length}`);

  // purchase history keyed by customer id when the API provides it (duplicate names stay separate), else by name
  const history = {};
  for (const inv of invoices) {
    if (inv.type !== 'sale') continue;
    const key = inv.customerId != null ? 'id:' + inv.customerId : 'n:' + inv.customer;
    const h = history[key] || (history[key] = { count: 0, total: 0, first: '9999', last: '' });
    h.count++; h.total += inv.total;
    if (inv.date > h.last) h.last = inv.date;
    if (inv.date < h.first) h.first = inv.date;
  }

  const meta = {};
  try { for (const m of JSON.parse(readFileSync(join(REPO_ROOT, 'data', 'customer-metadata.json'), 'utf8'))) meta[norm(m.name)] = m; } catch { /* optional */ }

  const aged = customers.filter((c) => (c.debitAmount || 0) > 0).map((c) => {
    const name = norm(c.name);
    const h = history['id:' + c.id] || history['n:' + name] || null;
    const days = h && h.last ? Math.max(0, daysBetween(h.last, today)) : null;
    const b = days == null ? BUCKETS[4] : BUCKETS.find((x) => days <= x.max);
    const debt = c.debitAmount || 0, paid = c.totalPaid || 0;
    let risk = ['low', '#10B981', 'منخفض'];
    if (paid === 0 && debt > 500) risk = ['critical', '#DC2626', 'حرج'];
    else if (paid === 0) risk = ['high', '#EF4444', 'عالي'];
    else if (debt > paid * 3) risk = ['medium', '#F59E0B', 'متوسط'];
    return {
      name, district: (meta[name] || {}).district || 'غير محدد', type: (meta[name] || {}).type || 'أخرى',
      debt: round2(debt), paid: round2(paid),
      lastSale: h ? h.last : '', firstSale: h && h.first !== '9999' ? h.first : '',
      daysSinceLast: days == null ? 999 : days, purchaseCount: h ? h.count : 0, avgInvoice: h && h.count ? round2(h.total / h.count) : 0,
      bucket: b.key, bucketColor: b.color, bucketLabel: b.label,
      risk: risk[0], riskColor: risk[1], riskLabel: risk[2],
    };
  }).sort((a, b) => b.debt - a.debt);

  const summary = BUCKETS.map((b) => {
    const rows = aged.filter((c) => c.bucket === b.key);
    const total = rows.reduce((s, c) => s + c.debt, 0);
    return { key: b.key, label: b.label, color: b.color, count: rows.length, totalDebt: round2(total), avgDebt: rows.length ? round2(total / rows.length) : 0 };
  });
  summary.forEach((s) => console.log(`${s.key}: ${s.count} customers, ${s.totalDebt}`));

  const agingData = { asOf: today, summary, totalDebt: round2(aged.reduce((s, c) => s + c.debt, 0)), totalCustomers: aged.length, customers: aged };
  let html = readReport();
  html = upsertConst(html, 'AGING_DATA', agingData, MARKERS.VIP);
  writeReport(normalizeBlankLines(html));
  console.log(`✓ Injected aging data (${aged.length} debtors, as of ${today})`);
}

main().catch((err) => { console.error('FATAL:', err.message); process.exit(1); });
