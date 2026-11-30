// fetch-q2-standalone.mjs — generates q2-tax.html (standalone Q2 2026 cash-basis VAT helper page).
// Q2 2026 is a closed period: this runs MANUALLY only (see full-update.yml input "refresh_q2").
// Fixed: Riyadh dates, one-day ranges for daily collections (start used to equal end), card sales
// ("Credit Card"/"Debit") were excluded from collected sales, and API text is now HTML-escaped.
import { writeFileSync } from 'fs';
import { join } from 'path';
import { REPO_ROOT, TZ, login, apiGet, fetchAllInvoices, normInvoice, dayRange, round2 } from './lib/common.mjs';

const YEAR = 2026;
const COLLECTED_AT_SALE = new Set(['Cash', 'Card', 'Credit Card', 'Debit', 'Rewaa Pay', 'SoftPos']);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const jsAttr = (v) => esc(JSON.stringify(String(v == null ? '' : v)));

async function fetchQ2Invoices(token) {
  const since = new Date(Date.UTC(YEAR, 3, 1) - 3 * 3600e3);
  const all = (await fetchAllInvoices(token, { stopBefore: since })).map(normInvoice).filter((i) => i.year === YEAR && i.month >= 4 && i.month <= 6);
  return all.map((i) => ({ date: i.date, num: i.num, customer: i.customer, isReturn: i.type === 'return', total: i.total, paidAmount: i.paid, pm: i.pm, isCredit: !COLLECTED_AT_SALE.has(i.pm) }));
}

async function fetchQ2DailyCollections(token) {
  const days = [];
  for (let month = 4; month <= 6; month++) {
    const dim = new Date(Date.UTC(YEAR, month, 0)).getUTCDate();
    for (let day = 1; day <= dim; day++) {
      const dStr = `${YEAR}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const { startDate, endDate } = dayRange(dStr);
      const data = await apiGet(token, `/reporting-bridge/dashboard/payment-methods-report?startDate=${startDate}&endDate=${endDate}&location=&timezone=${TZ}&startTime=00:00:00&endTime=23:59:59`);
      const v = (type) => data?.paymentMethodsValues?.find((p) => p.type === type)?.total || 0;
      const cash = v('Cash'), debit = v('CustomerDebit'), card = Math.abs(v('Card')), softpos = v('SoftPos');
      const total = cash + debit + card + softpos;
      if (total > 0) days.push({ date: dStr, cash: round2(cash), debit: round2(debit), card: round2(card), softpos: round2(softpos), total: round2(total) });
    }
  }
  return days;
}

function buildHTML(invoices, dailyCollections) {
  const sales = invoices.filter(i => !i.isReturn);
  const returns = invoices.filter(i => i.isReturn);
  
  // CASH SALES = payment method is Cash, Card, or Rewaa Pay (NOT Post Pay, NOT mixed)
  // These are DEFINITELY collected at invoice time in Q2
  const cashSales = sales.filter(i => COLLECTED_AT_SALE.has(i.pm));
  
  // Returns from CASH customers only (money was actually refunded)
  const cashCustomers = new Set(cashSales.map(i => i.customer));
  const cashReturns = returns.filter(i => cashCustomers.has(i.customer));
  
  // Credit returns (no cash refunded - just reduces debt)
  const creditReturns = returns.filter(i => !cashCustomers.has(i.customer));
  
  // Gross totals - SIMPLE and ACCURATE
  const grossCash = cashSales.reduce((s, i) => s + i.total, 0);
  const totalReturns = returns.reduce((s, r) => s + r.total, 0);
  const vat = grossCash * 15 / 115;
  
  // Credit sales
  const creditSales = sales.filter(i => !COLLECTED_AT_SALE.has(i.pm));
  const creditTotal = creditSales.reduce((s, i) => s + i.total, 0);
  
  // Daily totals
  const dailyTotal = dailyCollections.reduce((s, d) => s + d.total, 0);
  
  const dailyCash = dailyCollections.reduce((s, d) => s + d.cash, 0);
  const dailyDebit = dailyCollections.reduce((s, d) => s + d.debit, 0);
  const dailyCard = dailyCollections.reduce((s, d) => s + d.card, 0);
  
  const fmt = n => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  let html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>ضرائب Q2 2026 - بفته</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700;800&display=swap');
* { margin: 0; padding: 0; box-sizing: border-box; }
body { font-family: 'IBM Plex Sans Arabic', 'Segoe UI', sans-serif; background: #F0EEF8; color: #1a1a2e; line-height: 1.6; }

/* HEADER */
.header { background: linear-gradient(135deg, #333088 0%, #4D49A8 50%, #6366F1 100%); color: #fff; padding: 32px 20px; position: relative; overflow: hidden; }
.header::after { content: ''; position: absolute; top: -50%; right: -10%; width: 400px; height: 400px; background: rgba(255,255,255,0.05); border-radius: 50%; }
.header-inner { max-width: 1200px; margin: 0 auto; position: relative; z-index: 1; }
.header h1 { font-size: 2rem; font-weight: 800; margin-bottom: 6px; }
.header .subtitle { opacity: 0.85; font-size: 0.92rem; }
.header-badge { display: inline-flex; align-items: center; gap: 6px; background: rgba(255,255,255,0.15); padding: 4px 14px; border-radius: 100px; font-size: 0.78rem; margin-top: 10px; backdrop-filter: blur(10px); }

/* CONTAINER */
.container { max-width: 1200px; margin: -20px auto 0; padding: 0 20px 40px; position: relative; z-index: 2; }

/* CARDS */
.card { background: #fff; border-radius: 16px; padding: 28px; margin-bottom: 20px; box-shadow: 0 4px 24px rgba(51,48,136,0.06); border: 1px solid rgba(51,48,136,0.04); }
.card-title { font-size: 1.15rem; font-weight: 700; margin-bottom: 18px; padding-bottom: 14px; border-bottom: 2px solid #F3F0F8; display: flex; align-items: center; gap: 8px; }

/* KPI */
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-bottom: 24px; }
.kpi { padding: 24px 20px; border-radius: 16px; text-align: center; transition: transform 0.2s, box-shadow 0.2s; position: relative; overflow: hidden; }
.kpi:hover { transform: translateY(-4px); box-shadow: 0 8px 24px rgba(0,0,0,0.08); }
.kpi-icon { font-size: 2rem; margin-bottom: 8px; }
.kpi.cash { background: linear-gradient(135deg, #DCFCE7, #F0FDF4); border: 1px solid #BBF7D0; }
.kpi.returns { background: linear-gradient(135deg, #FEE2E2, #FEF2F2); border: 1px solid #FECACA; }
.kpi.vat { background: linear-gradient(135deg, #FEF3C7, #FFFBEB); border: 1px solid #FDE68A; }
.kpi-label { font-size: 0.8rem; color: #4B5563; margin-bottom: 8px; font-weight: 600; }
.kpi-value { font-size: 1.8rem; font-weight: 800; line-height: 1.2; }
.kpi-sub { font-size: 0.72rem; color: #6B7280; margin-top: 6px; }
.kpi-guarantee { position: absolute; top: 8px; left: 8px; font-size: 0.6rem; background: rgba(5,150,105,0.15); color: #059669; padding: 2px 8px; border-radius: 100px; font-weight: 700; }

/* TABLES */
table { width: 100%; border-collapse: collapse; font-size: 0.84rem; }
th { text-align: right; padding: 12px 10px; background: #F8F7FC; font-weight: 700; color: #333088; border-bottom: 2px solid #E8E5F0; position: sticky; top: 0; z-index: 1; }
td { padding: 10px; border-bottom: 1px solid #F3F0F8; }
tr:hover td { background: #FAFAFC; }
.amount { font-weight: 600; text-align: left; white-space: nowrap; }
.positive { color: #059669; }
.negative { color: #DC2626; }
tfoot tr { background: #F8F7FC !important; font-weight: 800; position: sticky; bottom: 0; }

/* TAGS */
.tag { display: inline-block; padding: 3px 12px; border-radius: 100px; font-size: 0.68rem; font-weight: 600; }
.tag-cash { background: #DCFCE7; color: #059669; }
.tag-card { background: #DBEAFE; color: #2563EB; }
.tag-credit { background: #FEF3C7; color: #D97706; }

/* SEARCH */
.search { width: 100%; padding: 12px 18px; border: 2px solid #E8E5F0; border-radius: 12px; font-size: 14px; margin-bottom: 14px; transition: border 0.2s; font-family: inherit; }
.search:focus { outline: none; border-color: #6366F1; box-shadow: 0 0 0 3px rgba(99,102,241,0.1); }

/* BOXES */
.note-box { padding: 16px 20px; border-radius: 12px; background: linear-gradient(135deg, #FEF3C7, #FFFBEB); border: 1px solid #FDE68A; font-size: 0.84rem; margin-top: 16px; line-height: 1.8; }
.warning-box { padding: 16px 20px; border-radius: 12px; background: linear-gradient(135deg, #FEE2E2, #FEF2F2); border: 1px solid #FECACA; font-size: 0.84rem; margin-top: 16px; line-height: 1.8; }
.table-wrap { max-height: 600px; overflow-y: auto; border-radius: 12px; border: 1px solid #F3F0F8; }

/* INVOICE CODE */
code { cursor: pointer; transition: all 0.15s; }
code:hover { transform: scale(1.05); }

/* SUMMARY TABLE */
.summary-table { width: 100%; font-size: 0.95rem; }
.summary-table td { padding: 14px 16px; }
.summary-table .vat-row { font-size: 1.1rem; }

/* FOOTER */
.footer { text-align: center; color: #6B7280; font-size: 0.78rem; margin: 32px 0; padding: 24px; }
.footer-logo { font-size: 1rem; font-weight: 700; color: #333088; margin-bottom: 6px; }

/* PRINT */
@media print { .header { background: #333088 !important; -webkit-print-color-adjust: exact; } .card { box-shadow: none; border: 1px solid #ddd; page-break-inside: avoid; } .search, .table-wrap { max-height: none; overflow: visible; } }
@media (max-width: 768px) { .kpi-grid { grid-template-columns: 1fr 1fr; } .header h1 { font-size: 1.4rem; } table { font-size: 0.72rem; } .card { padding: 16px; } }
</style>
</head>
<body>

<div class="header">
  <div class="header-inner">
    <h1>ضرائب القيمة المضافة - Q2 2026</h1>
    <p class="subtitle">الفترة: 1 أبريل - 30 يونيو 2026 | الأساس النقدي | جميع البيانات من منصة رواء</p>
    <span class="header-badge">للمراجعة مع المحاسب — آخر احتساب: ${new Date().toISOString().slice(0, 10)}</span>
  </div>
</div>

<div class="container">
  
  <div class="kpi-grid">
    <div class="kpi cash">
      <span class="kpi-guarantee">نقدي وقت البيع</span>
      <div class="kpi-icon">💵</div>
      <div class="kpi-label">مبيعات محصّلة (كاش/بطاقة/رواء باي)</div>
      <div class="kpi-value" style="color:#059669">${fmt(grossCash)}</div>
      <div class="kpi-sub">${cashSales.length} فاتورة | بيع + تحصيل فوري</div>
    </div>
    <div class="kpi returns">
      <div class="kpi-icon">↩️</div>
      <div class="kpi-label">كل المرتجعات (للمراجعة)</div>
      <div class="kpi-value" style="color:#DC2626">-${fmt(totalReturns)}</div>
      <div class="kpi-sub">${returns.length} فاتورة مرتجع</div>
    </div>
    <div class="kpi vat">
      <span class="kpi-guarantee">📋 ضريبة</span>
      <div class="kpi-icon">🧾</div>
      <div class="kpi-label">ضريبة القيمة المضافة (15%)</div>
      <div class="kpi-value" style="color:#D97706">${fmt(vat)}</div>
      <div class="kpi-sub">${fmt(grossCash)} × 15 ÷ 115</div>
    </div>
  </div>

  <div class="card">
    <div class="card-title">✅ المبيعات المحصّلة في Q2 (نقدي وبطاقة)</div>
    <p style="font-size:0.82rem;color:#6B7280;margin-bottom:12px">هذه الفواتير تم بيعها وتحصيلها فوراً (نقدي/بطاقة/رواء باي) في نفس اليوم خلال أبريل-يونيو 2026.</p>
    <input type="text" class="search" id="cashSearch" placeholder="🔍 بحث باسم العميل أو رقم الفاتورة..." oninput="filterTable('cashTable','cashSearch')">
    <div class="table-wrap">
      <table id="cashTable">
        <thead><tr><th>#</th><th>التاريخ</th><th>رقم الفاتورة</th><th>العميل</th><th>طريقة الدفع</th><th>المبلغ (ر.س)</th></tr></thead>
        <tbody>
          ${cashSales.sort((a,b) => a.date.localeCompare(b.date)).map((inv, i) => `
          <tr>
            <td>${i+1}</td>
            <td style="white-space:nowrap">${inv.date}</td>
            <td><code style="background:#F3F0F8;padding:2px 8px;border-radius:4px;cursor:pointer;font-size:0.75rem" onclick="navigator.clipboard.writeText(${jsAttr(inv.num)});this.textContent='تم'">${esc(inv.num)}</code></td>
            <td style="font-weight:600">${esc(inv.customer)}</td>
            <td><span class="tag ${inv.pm === 'Cash' ? 'tag-cash' : 'tag-card'}">${inv.pm === 'Cash' ? 'نقدي' : (inv.pm === 'Card' || inv.pm === 'Credit Card') ? 'بطاقة' : esc(inv.pm)}</span></td>
            <td class="amount positive">${fmt(inv.total)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr><td colspan="5">الإجمالي المحصّل</td><td class="amount positive">${fmt(grossCash)}</td></tr></tfoot>
      </table>
    </div>
  </div>

  <div class="card">
    <div class="card-title">↩️ المرتجعات في Q2</div>
    <p style="font-size:0.82rem;color:#6B7280;margin-bottom:12px">
      مرتجعات العملاء النقديين (باللون الأخضر) خصمت منها مبالغ فعلية - راجعها يدوياً.<br>
      مرتجعات العملاء الآجلين (${fmt(creditReturns.reduce((s,r)=>s+r.total,0))} ر.س) لا تخصم لأنها تقلل الدين فقط.
    </p>
    <div class="table-wrap">
      <table>
        <thead><tr><th>#</th><th>التاريخ</th><th>رقم الفاتورة</th><th>العميل</th><th>النوع</th><th>المبلغ (ر.س)</th></tr></thead>
        <tbody>
          ${returns.sort((a,b) => a.date.localeCompare(b.date)).map((r, i) => `
          <tr><td>${i+1}</td><td>${r.date}</td><td><code style="background:#FEE2E2;padding:2px 8px;border-radius:4px;font-size:0.75rem">${esc(r.num)}</code></td><td>${esc(r.customer)}</td><td><span class="tag ${cashCustomers.has(r.customer) ? 'tag-cash' : 'tag-credit'}">${cashCustomers.has(r.customer) ? 'نقدي' : 'آجل'}</span></td><td class="amount negative">-${fmt(r.total)}</td></tr>`).join('')}
        </tbody>
        <tfoot><tr><td colspan="5">الإجمالي</td><td class="amount negative">-${fmt(totalReturns)}</td></tr></tfoot>
      </table>
    </div>
  </div>

  <div class="card">
    <div class="card-title">📅 التحصيلات اليومية في Q2 (من تقارير رواء)</div>
    <p style="font-size:0.82rem;color:#6B7280;margin-bottom:12px">إجمالي ما تم تحصيله فعلياً كل يوم من منصة رواء (شامل الكاش والتحويلات والبطاقات)</p>
    <div class="table-wrap">
      <table>
        <thead><tr><th>التاريخ</th><th>كاش</th><th>تحصيل آجل</th><th>بطاقة</th><th>رواء باي</th><th>الإجمالي</th></tr></thead>
        <tbody>
          ${dailyCollections.sort((a,b) => a.date.localeCompare(b.date)).map(d => `
          <tr><td style="font-weight:600">${d.date}</td><td class="amount positive">${d.cash > 0 ? fmt(d.cash) : '-'}</td><td class="amount">${d.debit > 0 ? fmt(d.debit) : '-'}</td><td class="amount">${d.card > 0 ? fmt(d.card) : '-'}</td><td class="amount">${d.softpos > 0 ? fmt(d.softpos) : '-'}</td><td class="amount" style="font-weight:700">${fmt(d.total)}</td></tr>`).join('')}
        </tbody>
        <tfoot><tr><td>الإجمالي</td><td class="amount positive">${fmt(dailyCash)}</td><td class="amount">${fmt(dailyDebit)}</td><td class="amount">${fmt(dailyCard)}</td><td>-</td><td class="amount" style="font-weight:800">${fmt(dailyTotal)}</td></tr></tfoot>
      </table>
    </div>
  </div>

  <div class="card">
    <div class="card-title">📋 مبيعات آجلة في Q2 (لم تُحصّل فوراً)</div>
    <p style="font-size:0.82rem;color:#6B7280;margin-bottom:12px">فواتير صدرت كآجل (Post Pay) في أبريل-يونيو. تحصيلها يحتاج مراجعة كشف الحساب لتحديد التاريخ الدقيق.</p>
    <input type="text" class="search" id="creditSearch" placeholder="🔍 بحث باسم العميل..." oninput="filterTable('creditTable','creditSearch')">
    <div class="table-wrap">
      <table id="creditTable">
        <thead><tr><th>#</th><th>التاريخ</th><th>رقم الفاتورة</th><th>العميل</th><th>المبلغ (ر.س)</th></tr></thead>
        <tbody>
          ${creditSales.sort((a,b) => a.date.localeCompare(b.date)).map((inv, i) => `
          <tr><td>${i+1}</td><td style="white-space:nowrap">${inv.date}</td><td><code style="background:#FEF3C7;padding:2px 8px;border-radius:4px;cursor:pointer;font-size:0.75rem" onclick="navigator.clipboard.writeText(${jsAttr(inv.num)});this.textContent='تم'">${esc(inv.num)}</code></td><td style="font-weight:600">${esc(inv.customer)}</td><td class="amount">${fmt(inv.total)}</td></tr>`).join('')}
        </tbody>
        <tfoot><tr><td colspan="4">الإجمالي الآجل</td><td class="amount">${fmt(creditTotal)}</td></tr></tfoot>
      </table>
    </div>
    <div class="warning-box">
      ⚠️ <strong>تنبيه مهم:</strong> هذه المبيعات الآجلة قد تكون تحصّلت في Q2 أو في يوليو أو لازالت غير محصّلة. 
      يجب مراجعة كشف حساب كل عميل في رواء للتأكد من تاريخ التحصيل الفعلي.
      الضريبة المستحقة = فقط ما تم تحصيله فعلياً خلال أبريل-يونيو.
    </div>
  </div>

  <div class="card">
    <div class="card-title">📌 ملخص الضريبة المستحقة</div>
    <table>
      <tr><td style="padding:12px">مبيعات محصّلة (كاش/بطاقة/رواء باي)</td><td class="amount positive" style="padding:12px">${fmt(grossCash)}</td></tr>
      <tr style="background:#F8F7FC;font-weight:700"><td style="padding:12px">الأساس الخاضع للضريبة</td><td class="amount" style="padding:12px;font-weight:800">${fmt(grossCash)}</td></tr>
      <tr><td style="padding:12px">ضريبة القيمة المضافة المستحقة (15%)</td><td class="amount" style="padding:12px;color:#D97706;font-weight:800;font-size:1.1em">${fmt(vat)}</td></tr>
    </table>
    <div class="note-box">
      <strong>نطاق الأرقام:</strong> فواتير بيعت وحُصّلت وقت البيع (نقدي/بطاقة/رواء باي) في أبريل-يونيو — لا تشمل تحصيلات الآجل، فطابقها مع كشف رواء والمحاسب قبل الإقرار.<br><br>
      ⚠️ <strong>المرتجعات:</strong> راجع جدول المرتجعات. إذا رددت مبلغ نقدي لعميل، اخصمه من الضريبة.<br>
      مرتجعات العملاء الآجلين لا تخصم (لم يرد منها مبلغ نقدي).<br><br>
      ⚠️ <strong>التحصيلات الآجلة:</strong> إذا حصّلت من عملاء آجلين خلال Q2، أضف المبلغ للضريبة.
    </div>
  </div>

  <p style="text-align:center;color:#6B7280;font-size:0.78rem;margin:24px 0;padding:24px">
    <div class="footer-logo">بفته - التقرير الضريبي</div>
    تم إنشاء هذا التقرير من منصة رواء | ${new Date().toISOString().substring(0,10)}<br>
    جميع المبالغ بالريال السعودي وتشمل ضريبة القيمة المضافة
  </p>
</div>

<script>
function filterTable(tableId, inputId) {
  const q = document.getElementById(inputId).value.toLowerCase();
  document.querySelectorAll('#' + tableId + ' tbody tr').forEach(tr => {
    tr.style.display = tr.textContent.toLowerCase().includes(q) ? '' : 'none';
  });
}
</script>
</body>
</html>`;

  return html;
}

async function main() {
  console.log('=== Q2 Tax Standalone Report ===\n');
  const token = await login();
  console.log('✓ Authenticated');

  const invoices = await fetchQ2Invoices(token);
  console.log(`\nQ2 invoices: ${invoices.length}`);
  console.log(`  Sales: ${invoices.filter(i => !i.isReturn).length}`);
  console.log(`  Returns: ${invoices.filter(i => i.isReturn).length}`);
  console.log(`  Cash/Card: ${invoices.filter(i => !i.isReturn && !i.isCredit).length}`);
  console.log(`  Credit: ${invoices.filter(i => !i.isReturn && i.isCredit).length}`);

  const daily = await fetchQ2DailyCollections(token);
  console.log(`\nDaily collection days: ${daily.length}`);

  const html = buildHTML(invoices, daily);
  const outPath = join(REPO_ROOT, 'q2-tax.html');
  writeFileSync(outPath, html, 'utf-8');
  console.log(`\n✓ Report saved to ${outPath}`);
}

main().catch(err => { console.error('FATAL:', err.message); process.exit(1); });
