// build-site.mjs — builds the folder that is published (_site/) to GitHub Pages, and also to
// Cloudflare Pages (paftah.pages.dev) when the optional CLOUDFLARE_API_TOKEN secret is set.
//
// Only the files the site needs are copied. Data files (data/*.json), scripts, backups and workflow
// files are NOT published any more (they used to be, because the whole repository root was deployed).
//
// If the REPORT_PASSWORD env var (a repository secret) is set, every HTML page that contains business
// data is encrypted with AES-256-GCM (key derived with PBKDF2-SHA256, 600,000 iterations, random salt)
// and replaced by a small unlock page. Without the password the published files contain only ciphertext.
// The protection is only as strong as the password: use a long passphrase (4+ random words / 16+ chars).
//
// Usage: [REPORT_PASSWORD='…'] node scripts/build-site.mjs

import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { randomBytes, pbkdf2Sync, createCipheriv, createHash } from 'crypto';
import { REPO_ROOT } from './lib/common.mjs';

const OUT = join(REPO_ROOT, '_site');
const ITERATIONS = 600_000;
const password = process.env.REPORT_PASSWORD || '';
const DATA_PAGES = ['paftah-comprehensive-report.html', 'q2-tax.html'];
const PLAIN_FILES = ['paftah-logo.png', 'assets/chart.umd.js'];

const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

// The salt is fixed per site (optionally varied with REPORT_SALT) so the derived key stays the same across
// the twice-daily rebuilds — otherwise "remember me" would break after every update. The IV is random per build.
const SALT = createHash('sha256').update('paftah-report-v1:' + (process.env.REPORT_SALT || '')).digest().subarray(0, 16);
let derivedKey = null;
function encrypt(plaintext) {
  const salt = SALT, iv = randomBytes(12);
  const key = derivedKey || (derivedKey = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256'));
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]); // WebCrypto expects ciphertext||tag
  return { v: 1, kdf: 'PBKDF2-SHA256', iter: ITERATIONS, salt: salt.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64') };
}

function unlockPage(title, payload) {
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow, noarchive, nosnippet">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<title>${title}</title>
<link rel="icon" href="paftah-logo.png">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'IBM Plex Sans Arabic','Segoe UI',Tahoma,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#333088 0%,#9982BB 100%);padding:20px}
.box{background:#fff;border-radius:20px;padding:36px 28px;width:100%;max-width:400px;box-shadow:0 20px 60px rgba(30,27,75,.3);text-align:center;color:#1E1B4B}
img{width:96px;height:96px;object-fit:contain;margin-bottom:10px}
h1{font-size:1.25rem;margin-bottom:6px}p{font-size:.85rem;color:#636688;margin-bottom:20px;line-height:1.7}
input[type=password]{width:100%;padding:13px 16px;border:2px solid #E2E4F0;border-radius:12px;font:inherit;font-size:1rem;margin-bottom:12px;direction:ltr;text-align:center}
input[type=password]:focus{outline:none;border-color:#333088}
label{display:flex;gap:8px;align-items:center;justify-content:center;font-size:.8rem;color:#636688;margin-bottom:16px;cursor:pointer}
button{width:100%;min-height:46px;border:none;border-radius:12px;background:#333088;color:#fff;font:inherit;font-size:1rem;font-weight:700;cursor:pointer}
button[disabled]{opacity:.6;cursor:wait}.err{color:#DC2626;font-size:.85rem;margin-top:12px;min-height:1.2em}
</style>
</head>
<body>
<form class="box" id="f" autocomplete="on">
  <img src="paftah-logo.png" alt="" onerror="this.style.display='none'">
  <h1>${title}</h1>
  <p>هذه الصفحة تحتوي بيانات سرية ومحمية بكلمة مرور.</p>
  <input type="text" name="username" value="paftah-report" autocomplete="username" hidden>
  <input type="password" id="pw" autocomplete="current-password" placeholder="كلمة المرور" required autofocus aria-label="كلمة المرور">
  <label><input type="checkbox" id="remember"> تذكّرني على هذا الجهاز</label>
  <button type="submit" id="go">فتح</button>
  <div class="err" id="err" role="alert"></div>
</form>
<script id="payload" type="application/json">${JSON.stringify(payload)}</script>
<script>
(function () {
  var P = JSON.parse(document.getElementById('payload').textContent);
  var KEY_NAME = 'paftah-key-' + P.salt.slice(0, 12);
  function b64(s) { var b = atob(s), a = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
  function toB64(buf) { var a = new Uint8Array(buf), s = ''; for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); }
  function deriveRaw(pw) {
    return crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits'])
      .then(function (k) { return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64(P.salt), iterations: P.iter }, k, 256); });
  }
  function openWith(raw) {
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt'])
      .then(function (key) { return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(P.iv) }, key, b64(P.ct)); })
      .then(function (plain) { return new TextDecoder().decode(plain); });
  }
  // Replace this page with the report. document.open() is ignored while this page is still being
  // parsed, and a remembered key decrypts that fast, which appended the report under the password
  // form; so write only once parsing has finished.
  function show(html) {
    function go() { document.open(); document.write(html); document.close(); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(go, 0); }, { once: true });
    else setTimeout(go, 0);
  }
  function stored() { try { return sessionStorage.getItem(KEY_NAME) || localStorage.getItem(KEY_NAME); } catch (e) { return null; } }
  var saved = stored();
  if (saved) {
    var form = document.getElementById('f');
    form.style.visibility = 'hidden'; // no flash of the password form while a remembered key opens the report
    openWith(b64(saved)).then(show).catch(function () {
      try { sessionStorage.removeItem(KEY_NAME); localStorage.removeItem(KEY_NAME); } catch (e) {}
      form.style.visibility = '';
    });
  }
  document.getElementById('f').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = document.getElementById('go'), err = document.getElementById('err');
    if (!window.crypto || !crypto.subtle) { err.textContent = 'المتصفح لا يدعم فك التشفير — افتح الصفحة عبر https'; return; }
    // read the checkbox now: once the report replaces this page it no longer exists
    var remember = !!(document.getElementById('remember') && document.getElementById('remember').checked);
    btn.disabled = true; btn.textContent = 'جارٍ الفتح...'; err.textContent = '';
    deriveRaw(document.getElementById('pw').value).then(function (raw) {
      return openWith(raw).then(function (html) {
        try { sessionStorage.setItem(KEY_NAME, toB64(raw)); if (remember) localStorage.setItem(KEY_NAME, toB64(raw)); } catch (x) {}
        show(html);
      });
    }).catch(function () { btn.disabled = false; btn.textContent = 'فتح'; err.textContent = 'كلمة المرور غير صحيحة'; });
  });
})();
</script>
</body>
</html>
`;
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'assets'), { recursive: true });
for (const f of PLAIN_FILES) {
  if (!existsSync(join(REPO_ROOT, f))) { console.warn(`⚠ missing ${f}`); continue; }
  mkdirSync(dirname(join(OUT, f)), { recursive: true });
  copyFileSync(join(REPO_ROOT, f), join(OUT, f));
}
for (const page of DATA_PAGES) {
  const src = join(REPO_ROOT, page);
  if (!existsSync(src)) continue;
  const html = readFileSync(src, 'utf8');
  if (password) {
    const title = page.startsWith('q2') ? 'ضرائب Q2 - بفته' : 'التقرير الشامل - بفته';
    writeFileSync(join(OUT, page), unlockPage(title, encrypt(html)), 'utf8');
  } else {
    writeFileSync(join(OUT, page), html, 'utf8');
  }
}
// The site root opens the report itself (no redirect), so the short link is the whole address.
if (existsSync(join(OUT, 'paftah-comprehensive-report.html'))) copyFileSync(join(OUT, 'paftah-comprehensive-report.html'), join(OUT, 'index.html'));
writeFileSync(join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /\n', 'utf8');
// Response headers for Cloudflare Pages (GitHub Pages ignores this file).
writeFileSync(join(OUT, '_headers'), [
  '/*',
  '  X-Robots-Tag: noindex, nofollow, noarchive',
  '  Referrer-Policy: no-referrer',
  '  X-Content-Type-Options: nosniff',
  '  X-Frame-Options: DENY',
  '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
  '',
].join('\n'), 'utf8');
writeFileSync(join(OUT, '.nojekyll'), '', 'utf8');
if (password) {
  if (password.length < 12) console.log('::warning::REPORT_PASSWORD is short — use a long passphrase (16+ characters).');
  console.log(`✓ _site built — ${DATA_PAGES.length} data page(s) ENCRYPTED with REPORT_PASSWORD`);
} else {
  console.log('::warning::REPORT_PASSWORD secret is not set — the report is published WITHOUT password protection (customer names, phones and debts are publicly readable). Add the secret to enable encryption.');
  console.log('✓ _site built (plain, data files excluded)');
}
