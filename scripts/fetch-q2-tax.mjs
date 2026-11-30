// fetch-q2-tax.mjs — Q2_TAX_DATA for the "ضرائب Q2" tab (cash-basis helper for April–June 2026).
//
// Q2 2026 is a closed, historical period, so this script is NOT part of the daily run any more
// (customer payment totals keep changing, which made the historical Q2 figures drift every day).
// Run it manually only if the Q2 figures must be recomputed:  REWAA_PASSWORD='…' node scripts/fetch-q2-tax.mjs
//
// Business rules are unchanged from the previous version; fixed: Riyadh dates, the daily-collections
// date range (start == end), fragile regex parsing of PAFTAH_DATA, and the dead code-rewriting block.

import { MARKERS, TZ, login, apiGet, fetchAllInvoices, normInvoice, dayRange, readReport, writeReport, readConst, upsertConst, normalizeBlankLines, round2 } from './lib/common.mjs';

const YEAR = 2026;
const Q2_MONTHS = [4, 5, 6];

async function fetchQ2Collections(token) {
  const out = [];
  for (const month of Q2_MONTHS) {
    const days = new Date(Date.UTC(YEAR, month, 0)).getUTCDate();
    for (let day = 1; day <= days; day++) {
      const ymd = `${YEAR}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const { startDate, endDate } = dayRange(ymd);
      const data = await apiGet(token, `/reporting-bridge/dashboard/payment-methods-report?startDate=${startDate}&endDate=${endDate}&location=&timezone=${TZ}&startTime=00:00:00&endTime=23:59:59`);
      const v = (type) => data?.paymentMethodsValues?.find((p) => p.type === type)?.total || 0;
      const cash = v('Cash'), debit = v('CustomerDebit'), card = Math.abs(v('Card')), rewaaPay = v('SoftPos');
      if (cash > 0 || debit > 0 || card > 0 || rewaaPay > 0) out.push({ date: ymd, cash: round2(cash), customerDebit: round2(debit), card: round2(card), rewaaPay: round2(rewaaPay), total: round2(cash + debit + card + rewaaPay) });
    }
  }
  return out;
}

async function main() {
  const token = await login();
  const since = new Date(Date.UTC(YEAR, 0, 1) - 3 * 3600e3);
  const all = (await fetchAllInvoices(token, { stopBefore: since })).map(normInvoice).filter((i) => i.year === YEAR);

  // Q1 net purchases per customer (used to separate Q1 settlements from Q2 collections)
  const q1ByCustomer = {};
  for (const i of all.filter((x) => x.month <= 3)) {
    const name = i.customer || 'غير محدد';
    const r = q1ByCustomer[name] || (q1ByCustomer[name] = { q1Sales: 0, q1Returns: 0 });
    if (i.type === 'return') r.q1Returns += i.total; else r.q1Sales += i.total;
  }
  for (const r of Object.values(q1ByCustomer)) r.q1Net = r.q1Sales - r.q1Returns;

  const q2 = all.filter((i) => Q2_MONTHS.includes(i.month)).map((i) => {
    const isPostPay = i.pm === 'Post Pay' || i.pm === 'CustomerDebit' || i.pm === 'آجل';
    return { ...i, customerName: i.customer, isPostPay, actualCollected: isPostPay ? 0 : Math.max(0, i.paid) };
  });
  console.log(`Q2 invoices: ${q2.length}`);

  // 1) cash/card sales actually collected in Q2, net of the customer's Q2 returns
  const returnsByCustomer = {};
  for (const r of q2.filter((i) => i.type === 'return')) returnsByCustomer[r.customerName || 'غير محدد'] = (returnsByCustomer[r.customerName || 'غير محدد'] || 0) + r.total;
  const q2Paid = q2.filter((i) => i.type === 'sale' && i.actualCollected > 0);
  const customerMap = {};
  for (const inv of q2Paid) {
    const name = inv.customerName || 'غير محدد';
    const c = customerMap[name] || (customerMap[name] = { name, totalPaid: 0, totalSales: 0, invoiceCount: 0, dates: [] });
    c.totalPaid += inv.actualCollected; c.totalSales += inv.total; c.invoiceCount++; c.dates.push(inv.date);
  }
  for (const c of Object.values(customerMap)) c.totalPaid = Math.max(0, c.totalPaid - (returnsByCustomer[c.name] || 0));
  const customers = Object.values(customerMap).filter((c) => c.totalPaid > 0).sort((a, b) => b.totalPaid - a.totalPaid);

  // 2) credit (post-pay) sales of Q2 that customers have paid since (estimate — flagged for verification)
  let html = readReport();
  const pd = readConst(html, 'PAFTAH_DATA');
  if (!pd || !Array.isArray(pd.customers)) throw new Error('PAFTAH_DATA not found in the report — run update-report.mjs first');
  const paidMap = {};
  for (const c of pd.customers) paidMap[String(c.n).trim()] = { paid: +c.p || 0, debt: +c.db || 0 };
  const creditByCustomer = {};
  for (const i of q2.filter((x) => x.type === 'sale' && x.isPostPay)) {
    const name = i.customerName || 'غير محدد';
    const c = creditByCustomer[name] || (creditByCustomer[name] = { name, invoices: [], totalSales: 0 });
    c.invoices.push(i); c.totalSales += i.total;
  }
  const creditCollected = Object.values(creditByCustomer).map((c) => {
    const real = paidMap[c.name];
    if (!real || real.paid === 0) return null;
    const q1Net = q1ByCustomer[c.name] ? q1ByCustomer[c.name].q1Net : 0;
    if (real.paid - q1Net <= 0) return null;
    const q2Payment = Math.min(c.totalSales, Math.max(0, real.paid - q1Net));
    const needsVerify = q2Payment > 500;
    const dates = c.invoices.map((i) => i.date).sort();
    return {
      customerName: c.name, invoiceCount: c.invoices.length, invoiceNumbers: c.invoices.map((i) => i.num).join(', '),
      firstDate: dates[0], lastDate: dates[dates.length - 1], totalSales: round2(c.totalSales), q1Purchases: round2(q1Net),
      actualPaid: round2(q2Payment), totalPaidAll: round2(real.paid), remainingDebt: round2(Math.max(0, c.totalSales - q2Payment)),
      note: needsVerify ? 'يحتاج تأكيد — قد يكون التحصيل بعد يونيو (راجع كشف الحساب)' : `محصّل Q2: ${q2Payment.toFixed(0)} ر.س (بعد خصم Q1: ${q1Net.toFixed(0)})`,
      needsVerify,
    };
  }).filter(Boolean).sort((a, b) => b.actualPaid - a.actualPaid);

  const dailyCollections = await fetchQ2Collections(token);
  const totalCollected = customers.reduce((s, c) => s + c.totalPaid, 0);
  const q2Data = {
    period: `Q2 ${YEAR} (أبريل - يونيو)`,
    computedAt: new Date().toISOString().slice(0, 10),
    totalCollected: round2(totalCollected),
    totalCreditCollected: round2(creditCollected.reduce((s, c) => s + c.actualPaid, 0)),
    totalSales: round2(customers.reduce((s, c) => s + c.totalSales, 0)),
    customerCount: customers.length,
    invoiceCount: q2Paid.length,
    vatAmount: round2(totalCollected * 15 / 115),
    netAmount: round2(totalCollected * 100 / 115),
    note: 'فقط المبيعات النقدية/البطاقة في Q2 (أبريل-يونيو). تحصيلات الآجل تقديرية وتحتاج مطابقة مع كشوف الحساب.',
    customers: customers.map((c) => {
      const dates = c.dates.sort();
      return { name: c.name, totalPaid: round2(c.totalPaid), totalSales: round2(c.totalSales), invoiceCount: c.invoiceCount, firstDate: dates[0], lastDate: dates[dates.length - 1], vat: round2(c.totalPaid * 15 / 115), net: round2(c.totalPaid * 100 / 115) };
    }),
    creditCollected,
    dailyCollections,
  };
  html = upsertConst(html, 'Q2_TAX_DATA', q2Data, MARKERS.TAX);
  writeReport(normalizeBlankLines(html));
  console.log(`✓ Q2_TAX_DATA: ${customers.length} customers, collected ${q2Data.totalCollected}, VAT ${q2Data.vatAmount}, ${dailyCollections.length} collection days`);
}

main().catch((err) => { console.error('FATAL:', err.message); process.exit(1); });
