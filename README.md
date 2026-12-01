# بفته — التقرير التفاعلي الشامل

تقرير HTML واحد مكتفٍ ذاتياً (`paftah-comprehensive-report.html`) يُحدَّث تلقائياً من منصة **رواء** مرتين يومياً
ويُنشر على GitHub Pages: `https://awalemstore.github.io/customer-map/`
(النطاق `paftah.com` غير مربوط بهذا الموقع حالياً).

> ⚠️ التقرير يحتوي بيانات عملاء سرية (أسماء، جوالات، مديونيات). فعّل الحماية بكلمة مرور (أدناه)
> واجعل المستودع **خاصاً (Private)**.

## بنية الملف

| الجزء | المحتوى | من يعدّله |
|---|---|---|
| `<head>` + `<style>` + العلامات | التصميم وهيكل الصفحة | يدوياً |
| `<script id="paftah-data">` | سطور `const X = …;` للبيانات + تعليقات المراسي `// ===== …` | **السكريبتات فقط** |
| `<script>` الأخير | كود العرض (كل الأرقام تُحسب في المتصفح من البيانات) | يدوياً |

- لا تحذف أو تعدّل تعليقات المراسي داخل كتلة البيانات (`// ===== TAXES TAB` وأخواتها).
- السكريبتات لا تعدّل العلامات ولا الكود — فقط سطور البيانات (عبر `upsertConst` في `scripts/lib/common.mjs`).

## خط التحديث (`.github/workflows/full-update.yml`)

| الخطوة | السكريبت | ينتج |
|---|---|---|
| أساسية (توقف التشغيل عند فشلها) | `update-report.mjs` | `LAST_UPDATED`, `PAFTAH_DATA` (+`monthly`), `INVENTORY_DATA` |
| مستقلة | `fetch-dashboard.mjs` | `DAILY_SUMMARY`, `WEEKDAY_STATS`, `WEEKLY_REPORT`, `MONTHLY_REPORT`, `FULL_AUDIT`, `invoices` |
| مستقلة | `fetch-aging.mjs` | `AGING_DATA` |
| مستقلة | `customer-analytics.mjs` | `CUSTOMER_ANALYTICS` |
| مستقلة | `fetch-all-taxes.mjs` | `QUARTER_TAXES` (كل أرباع السنة حتى الربع الحالي) |
| مستقلة | `fetch-q1-returns.mjs` | `Q1_RETURNS_DATA` |
| مستقلة | `fetch-expenses.mjs` | `EXPENSES_DATA` |
| يدوية فقط (`refresh_q2`) | `fetch-q2-tax.mjs`, `fetch-q2-standalone.mjs` | `Q2_TAX_DATA`, `q2-tax.html` (فترة مغلقة) |
| حارس | `validate-report.mjs --fix` | يمنع الالتزام والنشر إذا كان التقرير معطوباً |
| نشر | `build-site.mjs` | مجلد `_site/` (فقط الملفات اللازمة، مشفّرة إن وُجد `REPORT_PASSWORD`) |

- الفترة = السنة الحالية بتوقيت الرياض تلقائياً (`REPORT_YEAR` لتغييرها). لا توجد أشهر أو سنوات مثبتة.
- أي فشل في الـ API يوقف السكريبت **قبل** الكتابة (لا بيانات ناقصة)، وتبقى البيانات السابقة، ويظهر في
  التقرير شارة "مصادر بيانات متأخرة".

## الأسرار (Settings → Secrets → Actions)

| السر | الغرض |
|---|---|
| `REWAA_PASSWORD` | كلمة مرور حساب رواء (إلزامي) |
| `REPORT_PASSWORD` | **موصى به**: يشفّر صفحات التقرير (AES-256-GCM + PBKDF2 600k). استخدم عبارة طويلة (16+ حرفاً) |
| `REPORT_SALT` | اختياري: لتغيير مفاتيح "تذكّرني" المحفوظة في المتصفحات |
| `CLOUDFLARE_API_TOKEN` | اختياري: مفتاح Cloudflare بصلاحية `Cloudflare Pages: Edit` لنشر نسخة على `paftah.pages.dev` (بدونه تُتخطّى الخطوة) |

## التشغيل محلياً

```bash
REWAA_PASSWORD='…' node scripts/update-report.mjs
node scripts/validate-report.mjs
REPORT_PASSWORD='…' node scripts/build-site.mjs   # يبني _site/
```

لا يوجد `package.json` ولا تبعيات — Node 22 فقط. مكتبة الرسوم Chart.js 4.4.7 مستضافة محلياً في `assets/`.

## ملفات البيانات

- `data/customer-metadata.json` — نوع وحي وجوال كل عميل (يُحرَّر يدوياً؛ المطابقة بالاسم بعد حذف المسافات الزائدة).
  العملاء غير الموجودين فيه يظهرون بنوع "أخرى" وحي "غير محدد" — راجع قسم "جودة بيانات العملاء" في التقرير.
- `data/city-map.json` — حي ← مدينة.
- لا تُحفظ نسخ خام من الـ API في المستودع (كانت تحتوي أرقام هويات وأرقام ضريبية).
