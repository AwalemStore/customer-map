// fetch-q1-returns.mjs — Q1_RETURNS_DATA: returns issued from April onwards (any later quarter, to date)
// that match a Q1 sale of the same customer. Q1 VAT was settled on the accrual basis, so these returns
// reduce the cash-basis VAT of later quarters.
//
// Matching per return: same customer + same amount (same date preferred, then exact amount, then ±1 SAR).
// Each Q1 sale can be matched by at most one return (it used to be reusable, double-counting deductions).
//
// Usage: REWAA_PASSWORD='…' node scripts/fetch-q1-returns.mjs

import { MARKERS, login, fetchAllInvoices, normInvoice, reportYear, readReport, writeReport, upsertConst, normalizeBlankLines, round2 } from './lib/common.mjs';

async function main() {
  const year = reportYear();
  const token = await login();
  const yearStart = new Date(Date.UTC(year, 0, 1) - 3 * 3600e3);
  const inv = (await fetchAllInvoices(token, { stopBefore: yearStart })).map(normInvoice).filter((i) => i.year === year);
  const q1Sales = inv.filter((i) => i.type === 'sale' && i.month <= 3);
  const laterReturns = inv.filter((i) => i.type === 'return' && i.month >= 4).sort((a, b) => a.date.localeCompare(b.date));
  console.log(`Q1 sales: ${q1Sales.length} | returns from April: ${laterReturns.length}`);

  const pool = {};
  for (const s of q1Sales) (pool[s.customer] = pool[s.customer] || []).push(s);
  const matched = [];
  let unmatched = 0;
  for (const r of laterReturns) {
    const sales = pool[r.customer] || [];
    const idx = [
      sales.findIndex((s) => s.date === r.date && Math.abs(s.total - r.total) < 0.005),
      sales.findIndex((s) => Math.abs(s.total - r.total) < 0.005),
      sales.findIndex((s) => Math.abs(s.total - r.total) < 1),
    ].find((i) => i >= 0);
    if (idx == null || idx < 0) { unmatched++; continue; }
    const [s] = sales.splice(idx, 1); // a sale can only be returned once
    matched.push({ customer: r.customer, returnInvoice: r.num, returnDate: r.date, returnAmount: round2(r.total), vat: round2(r.total * 15 / 115), net: round2(r.total * 100 / 115), originalSaleInvoice: s.num, originalSaleDate: s.date, originalSaleAmount: round2(s.total) });
  }
  const total = matched.reduce((s, r) => s + r.returnAmount, 0);
  const data = { count: matched.length, totalReturns: round2(total), vatDeduction: round2(total * 15 / 115), netDeduction: round2(total * 100 / 115), returns: matched };
  console.log(`Matched: ${matched.length} (unmatched later returns: ${unmatched}) | total ${data.totalReturns} | VAT ${data.vatDeduction}`);

  let html = readReport();
  html = upsertConst(html, 'Q1_RETURNS_DATA', data, MARKERS.Q1);
  writeReport(normalizeBlankLines(html));
  console.log('✓ Injected Q1_RETURNS_DATA');
}

main().catch((err) => { console.error('FATAL:', err.message); process.exit(1); });
