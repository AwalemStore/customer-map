// customer-analytics.mjs — CUSTOMER_ANALYTICS: new customers per month, repeat and VIP customers,
// for every month of the report year to date (previously frozen at January–July).
//
// "New" = first purchase ever within the fetched window (which starts one year earlier), so long-time
// customers are no longer counted as "new" in January. Walk-in sales without a customer name are ignored.
//
// Usage: REWAA_PASSWORD='…' node scripts/customer-analytics.mjs

import { AR_MONTHS, MARKERS, login, fetchAllInvoices, normInvoice, reportYear, reportMonths, readReport, writeReport, upsertConst, normalizeBlankLines, round2 } from './lib/common.mjs';

async function main() {
  const year = reportYear();
  const token = await login();
  const since = new Date(Date.UTC(year - 1, 0, 1) - 3 * 3600e3);
  const all = (await fetchAllInvoices(token, { stopBefore: since })).map(normInvoice).filter((i) => i.type === 'sale' && i.customer);
  const thisYear = all.filter((i) => i.year === year);
  console.log(`Sale invoices with a customer: ${all.length} since ${year - 1}, ${thisYear.length} in ${year}`);

  const firstSeen = {};
  for (const i of all) if (!firstSeen[i.customer] || i.date < firstSeen[i.customer]) firstSeen[i.customer] = i.date;

  const newCustomersByMonth = reportMonths(year).map((m) => {
    const names = Object.entries(firstSeen).filter(([, d]) => +d.slice(0, 4) === year && +d.slice(5, 7) === m).sort((a, b) => a[1].localeCompare(b[1])).map(([n]) => n);
    return { month: AR_MONTHS[m - 1], monthNum: m, count: names.length, customers: names.slice(0, 5) };
  });

  const stats = {};
  for (const i of thisYear) {
    const s = stats[i.customer] || (stats[i.customer] = { count: 0, total: 0, dates: [], months: new Set() });
    s.count++; s.total += i.total; s.dates.push(i.date); s.months.add(i.month);
  }
  const repeat = Object.entries(stats).filter(([, s]) => s.count >= 2).map(([name, s]) => {
    const dates = s.dates.sort();
    return { name, purchases: s.count, totalSpent: round2(s.total), monthsActive: s.months.size, firstPurchase: dates[0], lastPurchase: dates[dates.length - 1], avgPerPurchase: round2(s.total / s.count) };
  }).sort((a, b) => b.purchases - a.purchases || b.totalSpent - a.totalSpent);
  const vip = repeat.filter((c) => c.purchases >= 5 || c.totalSpent >= 1000);

  const analytics = {
    year,
    newCustomersByMonth,
    totalNewCustomers: newCustomersByMonth.reduce((s, m) => s + m.count, 0),
    repeatCustomers: repeat.slice(0, 100),
    repeatCount: repeat.length,
    vipCustomers: vip,
    vipCount: vip.length,
    totalActiveCustomers: Object.keys(stats).length,
  };
  let html = readReport();
  html = upsertConst(html, 'CUSTOMER_ANALYTICS', analytics, MARKERS.Q1);
  writeReport(normalizeBlankLines(html));
  console.log(`✓ Injected customer analytics: active=${analytics.totalActiveCustomers} repeat=${repeat.length} vip=${vip.length} new=${analytics.totalNewCustomers}`);
}

main().catch((err) => { console.error('FATAL:', err.message); process.exit(1); });
