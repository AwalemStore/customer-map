// fetch-dashboard.mjs — sales activity datasets for the whole report year to date:
//   DAILY_SUMMARY, WEEKDAY_STATS, WEEKLY_REPORT, MONTHLY_REPORT, FULL_AUDIT and the `invoices` list.
// (QUARTER_TAXES is produced only by fetch-all-taxes.mjs — two producers used to overwrite each other.)
//
// Usage: REWAA_PASSWORD='…' node scripts/fetch-dashboard.mjs

import {
  TZ, AR_MONTHS, MARKERS, login, apiGet, fetchAllInvoices, normInvoice, monthRange, dayRange, reportYear, reportMonths,
  weekStartSaturday, arPeriod, readReport, writeReport, upsertConst, normalizeBlankLines, round2,
} from './lib/common.mjs';

const WEEKDAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function main() {
  const year = reportYear();
  const token = await login();
  console.log(`✓ Authenticated — year ${year}`);

  // 1. Daily totals (official Rewaa dashboard numbers), month by month
  const allDaily = [];
  for (const m of reportMonths(year)) {
    const { startDate, endDate } = monthRange(year, m);
    const days = await apiGet(token, `/reporting-bridge/dashboard/charts/days?startDate=${startDate}&endDate=${endDate}&timezone=${TZ}&startTime=00:00:00&endTime=23:59:59`);
    if (!Array.isArray(days)) throw new Error(`charts/days for month ${m} did not return an array`);
    allDaily.push(...days);
  }
  // de-duplicate by date (month boundaries can overlap) and keep the report year only
  const dailyByDate = {};
  for (const d of allDaily) {
    const date = String(d.date || '').slice(0, 10);
    if (date.slice(0, 4) !== String(year)) continue;
    dailyByDate[date] = d;
  }
  const dates = Object.keys(dailyByDate).sort();
  console.log(`[1] daily entries: ${dates.length}`);

  // 2. Cash received per day (payment-methods report), 5 requests in parallel
  const cashByDate = {};
  await mapLimit(dates, 5, async (date) => {
    const { startDate, endDate } = dayRange(date);
    const data = await apiGet(token, `/reporting-bridge/dashboard/payment-methods-report?startDate=${startDate}&endDate=${endDate}&timezone=${TZ}&startTime=00:00:00&endTime=23:59:59`);
    const values = data?.paymentMethodsValues || [];
    cashByDate[date] = values.find((x) => x.type === 'Cash')?.total || 0;
  });
  console.log(`[2] payment data: ${Object.keys(cashByDate).length} days`);

  // 3. Invoices of the report year (Riyadh calendar dates)
  const yearStart = new Date(Date.UTC(year, 0, 1) - 3 * 3600e3);
  const invoices = (await fetchAllInvoices(token, { stopBefore: yearStart })).map(normInvoice).filter((i) => i.year === year);
  console.log(`[3] invoices ${year}: ${invoices.length}`);
  const invByDate = {};
  for (const i of invoices) (invByDate[i.date] = invByDate[i.date] || []).push(i);

  // 4. Daily summary
  const daily = dates.map((date) => {
    const d = dailyByDate[date];
    const sales = d.sales || 0, returns = d.returns || 0, salesCount = d.salesCount || 0;
    const dayInv = invByDate[date] || [];
    const saleInv = dayInv.filter((i) => i.type === 'sale');
    const cashInvTotal = saleInv.filter((i) => i.pm === 'Cash').reduce((s, i) => s + i.total, 0);
    const reportCash = cashByDate[date] || 0;
    return {
      date,
      sales: round2(sales),
      salesCount,
      returns: round2(returns),
      returnsCount: dayInv.filter((i) => i.type === 'return').length,
      net: round2(sales - returns),
      cashSales: round2(cashInvTotal),
      cashCollections: round2(Math.max(0, reportCash - cashInvTotal)),
      creditSales: round2(sales - cashInvTotal),
      totalCashIn: round2(reportCash),
      customers: new Set(saleInv.filter((i) => i.customer).map((i) => i.customer)).size,
    };
  }).sort((a, b) => b.date.localeCompare(a.date));
  if (!daily.length) throw new Error('no daily data — refusing to overwrite the report');

  // 5. Weekday stats
  const weekdayStats = WEEKDAYS.map((name, i) => {
    const rows = daily.filter((d) => new Date(d.date + 'T00:00:00Z').getUTCDay() === i);
    const total = rows.reduce((s, d) => s + d.sales, 0);
    return { day: name, count: rows.reduce((s, d) => s + d.salesCount, 0), total: round2(total), avg: rows.length ? round2(total / rows.length) : 0 };
  });

  // 6. Audit summary
  const sum = (f) => daily.reduce((s, d) => s + f(d), 0);
  const totalSalesCount = sum((d) => d.salesCount);
  const audit = {
    period: arPeriod(daily[daily.length - 1].date, daily[0].date),
    totalDays: daily.length,
    totalInvoices: invoices.length,
    totalSalesInvoices: invoices.filter((i) => i.type === 'sale').length,
    totalReturnInvoices: invoices.filter((i) => i.type === 'return').length,
    totalSales: round2(sum((d) => d.sales)),
    totalReturns: round2(sum((d) => d.returns)),
    netSales: round2(sum((d) => d.net)),
    totalCashSales: round2(sum((d) => d.cashSales)),
    totalCashCollections: round2(sum((d) => d.cashCollections)),
    totalCashIn: round2(sum((d) => d.totalCashIn)),
    totalCreditSales: round2(sum((d) => d.creditSales)),
    totalSalesCount,
    totalCustomers: new Set(invoices.filter((i) => i.customer).map((i) => i.customer)).size,
    avgDailySales: round2(sum((d) => d.sales) / daily.length),
    avgInvoice: totalSalesCount ? round2(sum((d) => d.sales) / totalSalesCount) : 0,
    returnRate: sum((d) => d.sales) ? +((sum((d) => d.returns) / sum((d) => d.sales)) * 100).toFixed(1) : 0,
  };

  // 7. Weekly report (weeks run Saturday → Friday)
  const weekMap = {};
  for (const d of daily) {
    const key = weekStartSaturday(d.date);
    const w = weekMap[key] || (weekMap[key] = { weekStart: key, days: [], sales: 0, salesCount: 0, returns: 0, cashSales: 0, cashCollections: 0, creditSales: 0, totalCashIn: 0, customers: new Set() });
    w.days.push(d.date);
    w.sales += d.sales; w.salesCount += d.salesCount; w.returns += d.returns;
    w.cashSales += d.cashSales; w.cashCollections += d.cashCollections; w.creditSales += d.creditSales; w.totalCashIn += d.totalCashIn;
    for (const i of invByDate[d.date] || []) if (i.type === 'sale' && i.customer) w.customers.add(i.customer);
  }
  const weekly = Object.values(weekMap).map((w) => ({
    weekStart: w.weekStart, weekEnd: w.days.sort().pop(), activeDays: w.days.length,
    sales: round2(w.sales), salesCount: w.salesCount, returns: round2(w.returns), net: round2(w.sales - w.returns),
    cashSales: round2(w.cashSales), cashCollections: round2(w.cashCollections), creditSales: round2(w.creditSales), totalCashIn: round2(w.totalCashIn),
    avgPerDay: w.days.length ? round2(w.sales / w.days.length) : 0, avgInvoice: w.salesCount ? round2(w.sales / w.salesCount) : 0,
    uniqueCustomers: w.customers.size,
  })).sort((a, b) => b.weekStart.localeCompare(a.weekStart));

  // 8. Monthly report
  const monthly = [];
  for (const m of reportMonths(year)) {
    const rows = daily.filter((d) => +d.date.slice(5, 7) === m);
    if (!rows.length) continue;
    const s = (f) => rows.reduce((acc, d) => acc + f(d), 0);
    const best = rows.reduce((a, b) => (a.sales > b.sales ? a : b));
    monthly.push({
      month: AR_MONTHS[m - 1], monthNum: m, year,
      sales: round2(s((d) => d.sales)), salesCount: s((d) => d.salesCount), returns: round2(s((d) => d.returns)), returnsCount: s((d) => d.returnsCount),
      net: round2(s((d) => d.net)), cashSales: round2(s((d) => d.cashSales)), cashCollections: round2(s((d) => d.cashCollections)),
      creditSales: round2(s((d) => d.creditSales)), totalCashIn: round2(s((d) => d.totalCashIn)), activeDays: rows.length,
      avgPerDay: round2(s((d) => d.sales) / rows.length), avgInvoice: s((d) => d.salesCount) ? round2(s((d) => d.sales) / s((d) => d.salesCount)) : 0,
      bestDay: { date: best.date, sales: best.sales },
    });
  }

  // 9. Clean invoice list for the page (number, date, type, amount only — no customer names)
  const seen = new Set();
  const cleanInvoices = invoices.filter((i) => { const k = i.num || i.id; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((i) => ({ date: i.date, num: i.num, type: i.type, amount: round2(i.total) }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.num.localeCompare(a.num));

  let html = readReport();
  html = upsertConst(html, 'DAILY_SUMMARY', daily, MARKERS.TAXES);
  html = upsertConst(html, 'WEEKDAY_STATS', weekdayStats, MARKERS.TAXES);
  html = upsertConst(html, 'WEEKLY_REPORT', weekly, MARKERS.TAXES);
  html = upsertConst(html, 'MONTHLY_REPORT', monthly, MARKERS.TAXES);
  html = upsertConst(html, 'FULL_AUDIT', audit, MARKERS.TAXES);
  html = upsertConst(html, 'invoices', cleanInvoices, MARKERS.TAXES);
  writeReport(normalizeBlankLines(html));
  console.log(`✓ Injected: ${daily.length} days, ${weekly.length} weeks, ${monthly.length} months, ${cleanInvoices.length} invoices (${audit.period})`);
}

main().catch((err) => { console.error('FATAL:', err.message); process.exit(1); });
