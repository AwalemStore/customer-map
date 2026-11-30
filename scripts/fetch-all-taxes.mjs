// fetch-all-taxes.mjs — QUARTER_TAXES for every quarter of the report year up to the current one.
// Cash-basis helper figures: VAT on collected = collected × 15 / 115. (Review with the accountant.)
//
// Usage: REWAA_PASSWORD='…' node scripts/fetch-all-taxes.mjs

import { MARKERS, login, fetchAllInvoices, normInvoice, reportYear, reportQuarters, readReport, writeReport, upsertConst, normalizeBlankLines, round2 } from './lib/common.mjs';

const sumBy = (rows, f) => rows.reduce((s, r) => s + f(r), 0);

async function main() {
  const year = reportYear();
  const token = await login();
  const yearStart = new Date(Date.UTC(year, 0, 1) - 3 * 3600e3);
  const invoices = (await fetchAllInvoices(token, { stopBefore: yearStart })).map(normInvoice).filter((i) => i.year === year);
  console.log(`Invoices ${year}: ${invoices.length}`);

  const quarterData = {};
  for (const q of reportQuarters(year)) {
    const qInv = invoices.filter((i) => q.months.includes(i.month));
    const sales = qInv.filter((i) => i.type === 'sale');
    const returns = qInv.filter((i) => i.type === 'return');
    const byPm = (pm) => sales.filter((i) => i.pm === pm);
    const bucket = (rows) => ({ count: rows.length, total: round2(sumBy(rows, (i) => i.total)) });
    const totalSales = sumBy(sales, (i) => i.total);
    const totalReturns = sumBy(returns, (i) => i.total);
    const totalCollected = sumBy(sales, (i) => i.paid);

    const paying = {};
    for (const i of sales) {
      if (i.paid <= 0) continue;
      const p = paying[i.customer] || (paying[i.customer] = { totalPaid: 0, count: 0, dates: [] });
      p.totalPaid += i.paid; p.count++; p.dates.push(i.date);
    }
    const customers = Object.entries(paying).map(([name, p]) => {
      const dates = p.dates.sort();
      return { name, totalPaid: round2(p.totalPaid), vat: round2(p.totalPaid * 15 / 115), net: round2(p.totalPaid * 100 / 115), invoiceCount: p.count, firstDate: dates[0], lastDate: dates[dates.length - 1] };
    }).sort((a, b) => b.totalPaid - a.totalPaid);

    quarterData[q.key] = {
      name: q.name, period: q.period, months: q.months,
      totalSales: round2(totalSales), totalReturns: round2(totalReturns), netSales: round2(totalSales - totalReturns),
      totalCollected: round2(totalCollected), salesCount: sales.length, returnsCount: returns.length,
      payingCustomerCount: customers.length,
      vatOnCollected: round2(totalCollected * 15 / 115), netAfterVat: round2(totalCollected * 100 / 115),
      paymentBreakdown: { cash: bucket(byPm('Cash')), postPay: bucket(byPm('Post Pay')), card: bucket(byPm('Credit Card')), rewaaPay: bucket(byPm('Rewaa Pay')), debit: bucket(byPm('Debit')) },
      returns: returns.map((r) => ({ invoice: r.num, date: r.date, amount: round2(r.total), customer: r.customer, vat: round2(r.total * 15 / 115) })).sort((a, b) => b.amount - a.amount),
      customers,
    };
    console.log(`${q.key} ${q.period}: sales=${round2(totalSales)} (${sales.length}) returns=${round2(totalReturns)} collected=${round2(totalCollected)} vat=${round2(totalCollected * 15 / 115)} payers=${customers.length}`);
  }
  if (!Object.keys(quarterData).length) throw new Error('no quarters computed');

  let html = readReport();
  html = upsertConst(html, 'QUARTER_TAXES', quarterData, MARKERS.VIP);
  writeReport(normalizeBlankLines(html));
  console.log('✓ Injected QUARTER_TAXES: ' + Object.keys(quarterData).join(', '));
}

main().catch((err) => { console.error('FATAL:', err.message); process.exit(1); });
