// fetch-expenses.mjs — EXPENSES_DATA: every expense voucher from Rewaa (paginated), with categories
// and monthly totals. Dates are converted to Asia/Riyadh (payment dates are stored as Riyadh midnight
// in UTC, so taking the first 10 characters used to shift every voucher one day earlier).
//
// Usage: REWAA_PASSWORD='…' node scripts/fetch-expenses.mjs

import { MARKERS, login, apiGet, reportYear, riyadhDate, readReport, writeReport, upsertConst, normalizeBlankLines, round2 } from './lib/common.mjs';

async function main() {
  const year = reportYear();
  const token = await login();
  const all = [];
  const limit = 100;
  let total = null;
  for (let offset = 0; ; offset += limit) {
    const data = await apiGet(token, `/expense-service/expenses?offset=${offset}&limit=${limit}&search=&sortOn=createdAt&sortBy=DESC&amount=&taxAmount=&createdAtFrom=2024-01-01&createdAtTo=${year + 1}-01-31`);
    if (total === null) total = data?.total ?? data?.meta?.total ?? null;
    const rows = data?.resultSet || data?.data || data?.expenses || [];
    for (const e of rows) {
      all.push({
        number: e.expenseNumber || e.number || e.reference || '',
        date: riyadhDate(e.paymentDateTime || e.createdAt || e.date) || '2020-01-01',
        description: String(e.name || e.description || e.note || '').trim(),
        category: String(e.category?.name || e.categoryName || (typeof e.category === 'string' ? e.category : '') || 'غير مصنف').trim(),
        amount: round2(parseFloat(e.totalAmount || e.amount || 0)),
        taxAmount: round2(parseFloat(e.taxAmount || 0)),
        vendor: e.vendor?.name || e.payee || e.supplier || '',
      });
    }
    if (rows.length < limit) break;
    if (offset > 50_000) throw new Error('expenses: pagination did not terminate');
  }
  if (total !== null && all.length < total) throw new Error(`expenses: fetched ${all.length} of ${total} — refusing to write a partial list`);
  if (!all.length) throw new Error('expenses: API returned no vouchers — refusing to overwrite existing data');
  all.sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));

  const group = (key) => {
    const m = {};
    for (const e of all) { const k = key(e); const r = m[k] || (m[k] = { count: 0, total: 0 }); r.count++; r.total += e.amount; }
    return m;
  };
  const byCategory = group((e) => e.category || 'غير مصنف');
  const byMonth = group((e) => e.date.slice(0, 7));
  const data = {
    total: all.length,
    totalAmount: round2(all.reduce((s, e) => s + e.amount, 0)),
    totalTax: round2(all.reduce((s, e) => s + e.taxAmount, 0)),
    categories: Object.entries(byCategory).sort((a, b) => b[1].total - a[1].total).map(([name, r]) => ({ name, count: r.count, total: round2(r.total) })),
    monthly: Object.entries(byMonth).sort().map(([month, r]) => ({ month, count: r.count, total: round2(r.total) })),
    expenses: all.map((e) => ({ ...e, total: e.amount })),
  };
  let html = readReport();
  html = upsertConst(html, 'EXPENSES_DATA', data, MARKERS.TAXES);
  writeReport(normalizeBlankLines(html));
  console.log(`✓ Injected ${all.length} expense vouchers (${all[0].date} → ${all[all.length - 1].date}), total ${data.totalAmount}`);
}

main().catch((err) => { console.error('FATAL:', err.message); process.exit(1); });
