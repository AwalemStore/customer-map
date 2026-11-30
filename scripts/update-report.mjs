// update-report.mjs — core refresh of the report's data block:
//   LAST_UPDATED, PAFTAH_DATA (customers / districts / types), PAFTAH_DATA.monthly, INVENTORY_DATA
//
// Usage: REWAA_PASSWORD='…' node scripts/update-report.mjs
// Optional: REWAA_EMAIL (default info@paftah.com), REPORT_YEAR (default: current year in Asia/Riyadh)
//
// The page itself computes every headline number from this data, so this script no longer
// regex-patches markup (those patches broke silently and one of them duplicated text on every run).
// Any API failure aborts the run before anything is written, so the previous good data stays live.

import { readFileSync } from 'fs';
import { join } from 'path';
import {
  REPO_ROOT, TZ, AR_MONTHS, MARKERS, login, apiGet, fetchAllCustomers, monthRange, reportYear, reportMonths,
  riyadhDate, riyadhIso, riyadhParts, readReport, writeReport, upsertConst, jsonForScript, normalizeBlankLines, round2,
} from './lib/common.mjs';

const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ');

async function fetchMonthlyStats(token, year) {
  console.log('[2/4] Monthly stats...');
  const months = [];
  for (const m of reportMonths(year)) {
    const { startDate, endDate } = monthRange(year, m);
    const s = await apiGet(token, `/reporting-bridge/dashboard/stats?startDate=${startDate}&endDate=${endDate}&branches=1,2,3&currentMonth=true&isAccountingInstalled=true&startTime=00:00:00&endTime=23:59:59&timezone=${TZ}`);
    if (s == null || typeof s.totalSales !== 'number') throw new Error(`stats for ${year}-${m} missing totalSales`);
    months.push({ month: m, year, totalSales: s.totalSales || 0, salesCount: s.salesCount || 0, grossProfit: s.grossProfit || 0 });
    console.log(`  ✓ ${year}-${String(m).padStart(2, '0')}: sales=${round2(s.totalSales)} count=${s.salesCount}`);
  }
  return months;
}

async function fetchExpensesByMonth(token, year) {
  console.log('[3/4] Expenses...');
  const records = [];
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const page = await apiGet(token, `/expense-service/expenses?offset=${offset}&limit=${limit}&search=&sortOn=createdAt&sortBy=DESC&amount=&taxAmount=&createdAtFrom=${year - 1}-01-01&createdAtTo=${year + 1}-01-31`);
    const rows = page?.resultSet || page?.data || [];
    records.push(...rows);
    if (rows.length < limit) break;
    if (offset > 50_000) throw new Error('expenses: pagination did not terminate');
  }
  const byMonth = {};
  for (const e of records) {
    const ymd = riyadhDate(e.paymentDateTime || e.createdAt || e.date);
    if (!ymd || +ymd.slice(0, 4) !== year) continue;
    const m = +ymd.slice(5, 7);
    byMonth[m] = (byMonth[m] || 0) + (parseFloat(e.totalAmount || e.amount || 0) || 0);
  }
  console.log(`  ✓ ${records.length} expense records`);
  return byMonth;
}

function loadMetadata() {
  const map = {};
  try {
    const metadata = JSON.parse(readFileSync(join(REPO_ROOT, 'data', 'customer-metadata.json'), 'utf8'));
    for (const m of metadata) map[norm(m.name)] = m;
  } catch (e) {
    console.warn('  ⚠ data/customer-metadata.json not readable — types/districts default to "أخرى"/"غير محدد"');
  }
  return map;
}

function buildPaftahData(apiCustomers) {
  const meta = loadMetadata();
  const customers = apiCustomers.map((c) => {
    const name = norm(c.name);
    const m = meta[name] || {};
    return {
      n: name,
      t: m.type || 'أخرى',
      d: m.district || 'غير محدد',
      ph: String(c.mobileNumber || m.phone || '').trim(),
      p: round2(c.totalPaid),
      db: round2(c.debitAmount),
    };
  });
  const districtMap = {};
  for (const c of customers) {
    const d = districtMap[c.d] || (districtMap[c.d] = { d: c.d, c: 0, p: 0, db: 0 });
    d.c++; d.p += c.p; d.db += c.db;
  }
  const districts = Object.values(districtMap).map((d) => ({ ...d, p: round2(d.p), db: round2(d.db) })).sort((a, b) => b.db - a.db);
  const types = {};
  for (const c of customers) types[c.t] = (types[c.t] || 0) + 1;
  return { districts, customers, types };
}

function buildMonthly(monthlyStats, expensesByMonth) {
  const today = riyadhParts();
  const rows = monthlyStats
    .filter((m) => (m.totalSales || 0) !== 0 || (m.salesCount || 0) > 0)
    .map((m) => {
      const sales = round2(m.totalSales), profit = round2(m.grossProfit), ops = m.salesCount || 0;
      const entry = {
        month: AR_MONTHS[m.month - 1], monthNum: m.month, year: m.year, sales, ops, profit,
        netIncome: round2(profit - (expensesByMonth[m.month] || 0)),
        margin: sales > 0 ? +((profit / sales) * 100).toFixed(1) : 0,
      };
      if (m.year === today.year && m.month === today.month) entry.note = `(1-${today.day})`;
      return entry;
    });
  const total = {
    month: 'الإجمالي',
    sales: round2(rows.reduce((s, m) => s + m.sales, 0)),
    ops: rows.reduce((s, m) => s + m.ops, 0),
    profit: round2(rows.reduce((s, m) => s + m.profit, 0)),
    netIncome: round2(rows.reduce((s, m) => s + m.netIncome, 0)),
    isTotal: true,
  };
  total.margin = total.sales > 0 ? +((total.profit / total.sales) * 100).toFixed(1) : 0;
  return [...rows, total];
}

async function main() {
  const year = reportYear();
  console.log(`=== Paftah report update (year ${year}) — ${new Date().toISOString()} ===`);
  console.log('[1/4] Login...');
  const token = await login();

  const [monthlyStats, expensesByMonth, apiCustomers] = await Promise.all([
    fetchMonthlyStats(token, year),
    fetchExpensesByMonth(token, year),
    fetchAllCustomers(token),
  ]);
  console.log(`  ✓ ${apiCustomers.length} customers`);
  if (!apiCustomers.length) throw new Error('customer list is empty — refusing to overwrite the report');
  console.log('[4/4] Inventory value...');
  let inventory = null;
  try {
    const inv = await apiGet(token, '/reporting-bridge/dashboard/v2/todays-inventory-value?locationIds=');
    if (inv && inv.inventoryValue != null) inventory = { value: round2(parseFloat(inv.inventoryValue)), asOf: riyadhParts().ymd };
  } catch (e) {
    console.warn('  ⚠ inventory value unavailable:', e.message); // optional — keep the previous value
  }

  const paftahData = buildPaftahData(apiCustomers);
  const monthly = buildMonthly(monthlyStats, expensesByMonth);

  let html = readReport();
  html = upsertConst(html, 'LAST_UPDATED', riyadhIso(), MARKERS.TAXES);
  html = upsertConst(html, 'PAFTAH_DATA', paftahData, MARKERS.TAXES);
  const monthlyLine = `PAFTAH_DATA.monthly = ${jsonForScript(monthly)};`;
  if (/^PAFTAH_DATA\.monthly = .*;[ \t]*$/m.test(html)) html = html.replace(/^PAFTAH_DATA\.monthly = .*;[ \t]*$/m, () => monthlyLine);
  else html = html.replace(/^(const PAFTAH_DATA = .*;[ \t]*)$/m, (l) => l + '\n' + monthlyLine);
  if (inventory) html = upsertConst(html, 'INVENTORY_DATA', inventory, MARKERS.TAXES);
  writeReport(normalizeBlankLines(html));

  const t = monthly[monthly.length - 1];
  const debt = paftahData.customers.reduce((s, c) => s + c.db, 0);
  console.log(`✓ Report updated: sales=${t.sales} profit=${t.profit} net=${t.netIncome} customers=${paftahData.customers.length} debt=${round2(debt)} inventory=${inventory ? inventory.value : 'n/a'}`);
}

main().catch((err) => {
  console.error('FATAL:', err.message);
  process.exit(1);
});
