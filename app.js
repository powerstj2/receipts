/* Receipts: private, on-device receipt capture for the "Itemize" sheet of
   Powers Real Estate Expenses. Everything is stored in this browser's IndexedDB on the phone.
   No network calls except loading the app's own files from the site it is installed from. */
'use strict';

const APP_VERSION = '1.4.0';

/* ---------------- tiny helpers ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const money = (n) => (n == null || isNaN(n) ? '' : (n < 0 ? '-$' : '$') + Math.abs(Number(n)).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','));
const num = (v) => { if (v == null || v === '') return null; const n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isNaN(n) ? null : n; };
const round2 = (n) => Math.round(n * 100 + (n >= 0 ? Number.EPSILON : -Number.EPSILON)) / 100;
const lc = (s) => String(s || '').trim().toLowerCase();
function niceDate(s) {
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
function usDate(s) { if (!s) return ''; const [y, m, d] = s.split('-'); return `${+m}/${+d}/${y}`; }
function dayStr(ts) { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}

/* ---------------- storage (IndexedDB) ---------------- */
const STORES = ['receipts', 'photos', 'settings'];
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('powers-receipts', 1);
    r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const getAll = (s) => tx(s, 'readonly', (st) => st.getAll());
const getOne = (s, id) => tx(s, 'readonly', (st) => st.get(id));
const putOne = (s, obj) => tx(s, 'readwrite', (st) => st.put(obj));
const delOne = (s, id) => tx(s, 'readwrite', (st) => st.delete(id));

/* ---------------- state ---------------- */
const state = { receipts: [], settings: {}, view: 'receipts', editing: null, copied: null };
async function loadAll() {
  state.receipts = await getAll('receipts');
  const s = await getAll('settings');
  state.settings = Object.fromEntries(s.map((x) => [x.id, x.value]));
  await renameAmex();
}
/* Column I used to say "x" for Amex. The sheet now has the card's name there (Payment Type), so change what was saved
   earlier on this phone, or comes back from an older backup. */
async function renameAmex() {
  for (const r of state.receipts) if (r.paidWith === 'x') { r.paidWith = 'Amex'; await putOne('receipts', r); }
  if (state.settings.lastPaid === 'x') await setSetting('lastPaid', 'Amex');
  const l = state.settings.lists;
  if (l && l.paidWith && l.paidWith.includes('x')) await setSetting('lists', { ...l, paidWith: [...new Set(l.paidWith.map((v) => (v === 'x' ? 'Amex' : v)))] });
}
async function setSetting(id, value) { state.settings[id] = value; await putOne('settings', { id, value }); }
const abc = (a) => [...a].sort((x, y) => x.localeCompare(y, 'en', { sensitivity: 'base', numeric: true }));
function lists() {
  const l = state.settings.lists || {};
  return { types: abc(l.types || SEED.types), companies: abc(l.companies || SEED.companies), paidWith: l.paidWith || SEED.paidWith };
}
async function addToList(kind, value) {
  const l = lists(); if (l[kind].some((x) => lc(x) === lc(value))) return;
  await setSetting('lists', { ...l, [kind]: [...l[kind], value] });
}

/* ---------------- vendors ----------------
   Suggestions come from the spreadsheet (SEED.vendors) plus every vendor saved in the app.
   Picking a vendor fills in the Type and Company it was last used with. */
function vendorNames() {
  const counts = new Map();
  for (const [v, , , n] of SEED.vendors) counts.set(v, n);
  for (const r of state.receipts) if (r.vendor) {
    const k = [...counts.keys()].find((x) => lc(x) === lc(r.vendor)) || r.vendor;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map((x) => x[0]);
}
function canonicalVendor(name) {
  if (!name) return name;
  return vendorNames().find((v) => lc(v) === lc(name)) || name;
}
function vendorDefaults(name) {
  if (!name) return null;
  const mine = state.receipts.filter((r) => lc(r.vendor) === lc(name) && r.lines && r.lines[0])
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0))[0];
  if (mine) return { type: mine.lines[0].type, company: mine.lines[0].company };
  const s = SEED.vendors.find((v) => lc(v[0]) === lc(name));
  return s ? { type: s[1], company: s[2] } : null;
}

/* ---------------- spreadsheet rows ----------------
   Itemize columns: A Date | B Vendor | C Type | D Company | E Amount | F Comments | G | H Payment Confirmed | I Payment Type (paid with)
   H is left blank: the user marks it once the payment has been checked. */
function lineAmounts(r) {
  const ls = r.lines || [];
  if (ls.length <= 1) return [r.total];
  const others = ls.slice(1).map((l) => num(l.amount) || 0);
  return [round2(r.total - others.reduce((a, b) => a + b, 0)), ...others];
}
function rowsFor(r) {
  const amts = lineAmounts(r); const sign = r.isReturn ? -1 : 1;
  return (r.lines || []).map((l, i) => ({
    date: r.date, vendor: r.vendor, type: l.type || '', company: l.company || '',
    amount: round2(sign * Math.abs(amts[i] || 0)), comments: l.comments || '', paid: r.paidWith || '',
  }));
}
const clean = (s) => String(s ?? '').replace(/[\t\r\n]+/g, ' ').trim();
function rowsToTSV(rows) {
  return rows.map((x) => [usDate(x.date), clean(x.vendor), clean(x.type), clean(x.company), x.amount.toFixed(2), clean(x.comments), '', '', clean(x.paid)].join('\t')).join('\r\n');
}
function rowsToCSV(rows) {
  const q = (s) => { s = String(s ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const head = ['Date', 'Vendor', 'Type', 'Company', 'Amount', 'Comments', '', 'Payment Confirmed', 'Payment Type'];
  return [head, ...rows.map((x) => [usDate(x.date), x.vendor, x.type, x.company, x.amount.toFixed(2), x.comments, '', '', x.paid])]
    .map((r) => r.map(q).join(',')).join('\r\n');
}
const sortByDate = (a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0);
const readyReceipts = () => state.receipts.filter((r) => !r.sentAt).sort(sortByDate);

/* ---------------- OCR (on-device, Tesseract) ---------------- */
let ocrWorkerP = null;
function getOcrWorker(onProgress) {
  if (!ocrWorkerP) {
    const base = new URL('ocr', location.href).href;
    ocrWorkerP = Tesseract.createWorker('eng', 1, {
      workerPath: base + '/worker.min.js',
      corePath: base,
      langPath: base,
      workerBlobURL: false,
      gzip: true,
      logger: (m) => ocrWorkerP && ocrWorkerP._cb && ocrWorkerP._cb(m),
    }).catch((e) => { ocrWorkerP = null; throw e; });
  }
  ocrWorkerP._cb = onProgress;
  return ocrWorkerP;
}
async function prepForOcr(blob, crop, adaptive) {
  const img = await blobToImage(blob);
  const scale = Math.min(1, 3000 / Math.max(img.width, img.height));
  let c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  let g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height);
  if (crop) {
    // Receipt photographed on lined notebook paper: keep only the widest band with no blue ruled lines.
    const W = c.width, H = c.height, d0 = g.getImageData(0, 0, W, H).data;
    const ok = [];
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < H; y += 2) { const i = (y * W + x) * 4; if (d0[i + 2] - d0[i] > 45 && d0[i + 2] - d0[i + 1] > 15) n++; }
      ok.push(n / (H / 2) < 0.004);
    }
    let best = null, cur = -1;
    for (let x = 0; x <= W; x++) {
      if (x < W && ok[x]) { if (cur < 0) cur = x; }
      else if (cur >= 0) { if (!best || x - 1 - cur > best[1] - best[0]) best = [cur, x - 1]; cur = -1; }
    }
    if (best && best[1] - best[0] >= W * 0.2 && best[1] - best[0] <= W * 0.95) {
      const p = Math.round(W * 0.01), x0 = best[0] + p, cw = best[1] - p - x0 + 1;
      const c2 = document.createElement('canvas'); c2.width = cw; c2.height = H;
      c2.getContext('2d').drawImage(c, x0, 0, cw, H, 0, 0, cw, H);
      c = c2; g = c.getContext('2d');
    }
  }
  const px = g.getImageData(0, 0, c.width, c.height); const d = px.data;
  if (adaptive) {
    // Faded thermal print: compare each pixel with its neighborhood so faint gray digits turn solid black.
    const W = c.width, H = c.height, n = W * H, Y = new Float32Array(n);
    for (let i = 0; i < n; i++) Y[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    const S = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) { s += Y[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + s; } }
    const r = Math.max(8, Math.round(W / 30));
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H - 1, y + r);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W - 1, x + r);
        const sum = S[(y1 + 1) * (W + 1) + x1 + 1] - S[y0 * (W + 1) + x1 + 1] - S[(y1 + 1) * (W + 1) + x0] + S[y0 * (W + 1) + x0];
        const v = Y[y * W + x] < (sum / ((x1 - x0 + 1) * (y1 - y0 + 1))) * 0.85 ? 0 : 255;
        const o = (y * W + x) * 4; d[o] = d[o + 1] = d[o + 2] = v;
      }
    }
    g.putImageData(px, 0, 0);
    return c;
  }
  for (let i = 0; i < d.length; i += 4) {
    let y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    y = (y - 128) * 1.5 + 128;
    y = y < 0 ? 0 : y > 255 ? 255 : y;
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  g.putImageData(px, 0, 0);
  return c;
}

/* Store names as printed on receipts -> the spelling used in your spreadsheet.
   STORE_SIGNS come first: they also recognize a store from its address block, slogan or website when the logo
   (which the reader can't read) is the only place the name appears, or the print garbles it ("LOUE'S"). */
const STORE_SIGNS = [
  [/L[O0][WUV]{1,2}E'?S\s*H[O0]ME|H[O0]ME\s*C[EF]NT[EF]RS|L[O0][WUV]{1,2}ES\s*[.,]?\s*C[O0U][MN]|L[O0][WUV]{1,2}ES\s*R[EF][WVN]|\bL[O0][WU]{1,2}E'?S\b/, 'Lowes'],
  [/HOME\s*DEPOT|HOMEDEPOT|HOW\s*DOERS|MORE\s*DONE|MOREDONE/, 'Home Depot'],
  [/WAL[-\s]?MART|SUPERCENT(ER|RE)/, 'Walmart'],
  [/MENARDS?\b|SAVE\s*BIG\s*MONEY/, 'Menards'],
];
const VENDOR_ALIASES = [
  [/CIRCLE\s*K\b/, 'Circle K'],
  [/QUIK\s*TRIP|\bQT\s*#?\s*\d/, 'QT'], [/MC\s*DONALD/, 'McDonalds'], [/AMAZON/, 'Amazon'],
  [/SAM'?S\s*CLUB/, 'Sams'], [/WALGREEN/, 'Walgreens'], [/CASEY'?S/, "Casey's"], [/SHERWIN/, 'Sherwin Williams'],
  [/DIERBERG/, 'Dierbergs'], [/HY[-\s]?VEE/, 'HyVee'], [/STARBUCKS/, 'Starbucks'], [/FAST\s*LANE/, 'Fastlane'],
  [/LOVE'?S\s*(TRAVEL|COUNTRY|#)/, 'Loves'], [/CULVER'?S/, 'Culvers'], [/DAIRY\s*QUEEN/, 'DQ'], [/STEAK\s*N?\s*'?\s*SHAKE/, 'Steak & Shake'],
  [/LION'?S\s*CHOICE/, 'Lions Choice'], [/O'?\s*REILLY/, "O'Reilly"], [/TACO\s*BELL/, 'Taco Bell'], [/PIZZA\s*HUT/, 'Pizza Hut'],
  [/DOLLAR\s*GENERAL/, 'Dollar General'], [/RURAL\s*KING/, 'Rural King'], [/BASS\s*PRO/, 'BassPro'], [/TOTAL\s*WINE/, 'Total Wine'],
  [/PHILLIPS\s*66/, 'Philips 66'], [/BREAK\s*TIME/, 'Breaktime'], [/HUCK'?S/, 'Hucks'], [/WHITE\s*CASTLE/, 'White Castle'],
  [/JIMMY\s*JOHN/, 'Jimmy Johns'], [/\bKFC\b|KENTUCKY FRIED/, 'KFC'], [/\bUSPS\b|POSTAL SERVICE/, 'USPS'], [/FLOOR\s*(&|AND)\s*D[EÉ]COR/, 'Floor Décor'],
  [/PETSMART/, 'PetsMart'], [/MOTO\s*MART/, 'Motomart'], [/BEST\s*BUY/, 'Best Buy'], [/COSTCO/, 'Costco'], [/SCHNUCK/, 'Schnucks'],
  [/ACE\s*HARDWARE/, 'Ace Hardware'], [/TRACTOR\s*SUPPLY/, 'Tractor Supply'], [/TEXAS\s*ROADHOUSE/, 'Texas Roadhouse'],
  [/JERSEY\s*MIKE/, 'Jersey Mikes'], [/HAMPTON\s*INN/, 'Hampton Inn'], [/MARRIOTT/, 'Marriott'], [/\bSHELL\b/, 'Shell'],
];
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const titleCase = (s) => s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/'S\b/g, "'s");
// "TOTAL" as faded print often reads: TOIAL, IOTAL, 1OIAL, 10TRL, ToT AL...
const TOTAL_WORD = /(?:^|[^A-Z0-9])(?:T\s?[O0Q]\s?T\s?[AR]\s?L|[1IJT][O0Q][1IJT][AR][L1I]|TOTL)(?![A-Z])/;
const SUB_WORD = /SU[B8]|SL\W?\d?T[O0]|[B8][LT1I]?[O0][T1I]?AL/; // SUBTOTAL, also misread as SL3TOIAL, qBloTAL...

/* Returns what it found, plus how sure it is: totalConf (6 = subtotal + tax adds up, 4-5 = on a TOTAL line,
   3 = on a card/payment line, 1 = just the biggest number) and vendorSure. */
function parseReceipt(text) {
  const out = { totalConf: 0, vendorSure: false };
  // Slashed zeros (Ø) are often read as O, @ or Ø inside numbers.
  const zeroFix = (line) => line.split(/(\s+)/).map((tok) => (/\d/.test(tok) && /^[\dOoØ@$.,:\/\-#]+$/.test(tok) ? tok.replace(/[OoØ@]/g, '0') : tok)).join('');
  const lines = text.replace(/\r/g, '').split('\n').map((s) => zeroFix(s.replace(/\s+/g, ' ').trim())).filter(Boolean);
  const UL = lines.map((l) => l.toUpperCase());
  const U = UL.join('\n');
  const today = todayStr();

  // --- date ---
  // Skip dates that aren't the purchase date: original-sale dates on returns, return-policy deadlines, expirations.
  const Ud = UL.filter((l) => !/ORIG|EXPIRE|POLICY|RETURN\s*BY|VALID|\bEXP\b|BIRTH|DOB/.test(l)).join('\n');
  const dates = [];
  const validDate = (y, m, d) => {
    y = +y; m = +m; d = +d; if (y < 100) y += 2000;
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2020) return null;
    const s = `${y}-${pad(m)}-${pad(d)}`;
    return s > today ? null : s;
  };
  const variants = (s) => { const v = new Set([s, s.replace(/8/g, '0')]); for (let i = 0; i < s.length; i++) if (s[i] === '8') v.add(s.slice(0, i) + '0' + s.slice(i + 1)); return [...v]; };
  const tryDate = (y, m, d, idx) => {
    let s = validDate(y, m, d);
    if (!s) outer: for (const yy of variants(String(y))) for (const mm of variants(String(m))) for (const dd of variants(String(d))) { s = validDate(yy, mm, dd); if (s) break outer; }
    if (s) dates.push([idx, s]);
  };
  let m;
  const r1 = /(?:^|[^\d])(\d{1,2}) ?[\/\-.] ?(\d{1,2}) ?[\/\-.] ?(2\d{3}|\d{2}(?!\d))/g;
  while ((m = r1.exec(Ud))) tryDate(m[3], m[1], m[2], m.index);
  const r2 = /\b(20\d{2})[\/\-.](\d{1,2})[\/\-.](\d{1,2})\b/g;
  while ((m = r2.exec(Ud))) tryDate(m[1], m[2], m[3], m.index);
  const r3 = /\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s*(\d{1,2}),?\s*(\d{4}|\d{2})\b/g;
  while ((m = r3.exec(Ud))) tryDate(m[3], MONTHS[m[1]], m[2], m.index);
  const r4 = /\b(\d{1,2})[\s\-]?(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*[\s\-,]*(\d{4}|\d{2})\b/g;
  while ((m = r4.exec(Ud))) tryDate(m[3], MONTHS[m[2]], m[1], m.index);
  if (dates.length) {
    dates.sort((a, b) => a[0] - b[0]);
    const votes = new Map(); for (const [, s] of dates) votes.set(s, (votes.get(s) || 0) + 1);
    out.date = dates.reduce((best, [, s]) => (votes.get(s) > votes.get(best) ? s : best), dates[0][1]);
  }

  // --- total ---
  const amtRe = /(-\s*)?\$?\s*(\d{1,3}(?:,\d{3})+|\d{1,6})[.,](\d{2})(?!\d)(\s*-)?/g;
  const amountsIn = (l) => { const a = []; let x; amtRe.lastIndex = 0; while ((x = amtRe.exec(l))) a.push({ n: +(x[2].replace(/,/g, '') + '.' + x[3]), neg: !!(x[1] || x[4]) }); return a; };
  const score = (l) => {
    if (SUB_WORD.test(l) || /TAX|T[FA]X:|YOU\s*SAVED|SAVING|DISCOUNT|CHANGE|CASH\s*BACK|\bTIP\b|GRATUITY|\bITEMS?\b|\bQTY\b|POINTS/.test(l)) return 0;
    if (/GRAND\s*TOTAL|TOTAL\s*DUE|BALANCE\s*DUE|AMOUNT\s*DUE|AMT\s*DUE|TOTAL\s*AMOUNT|TOTAL\s*SALE|ORDER\s*TOTAL|INVOICE\s*TOTAL|TOTAL\s*CHARGED?|TOTAL\s*PAID|TOTAL\s*PURCHASE|TOTAL\s*RETURN|REFUND\s*TOTAL/.test(l)) return 5;
    if (/\bTOTAL\b/.test(l) || TOTAL_WORD.test(l)) return 4;
    if (/VISA|MASTER\s*CARD|\bMC\b|AMEX|AMERICAN\s*EXP|DISCOVER|DEBIT|CREDIT|CHARGE|TENDER|\bTEND\b|\bPAID\b|PAYMENT|\bSALE\b|\bAMOUNT\b|\bAMT\b|\bREFUND\b|USD/.test(l)) return 3;
    return 0;
  };
  const cands = [];
  UL.forEach((l, i) => {
    const sc = score(l); if (!sc) return;
    let a = amountsIn(l);
    if (!a.length && UL[i + 1] && !/[A-Z]{3,}/.test(UL[i + 1])) a = amountsIn(UL[i + 1]); // label on one line, amount on the next
    for (const x of a) if (x.n > 0 && x.n < 1000000) cands.push({ ...x, sc, i });
  });
  const allAmts = UL.flatMap(amountsIn).filter((x) => x.n > 0 && x.n < 1000000);
  const seen = (n) => allAmts.filter((x) => Math.abs(x.n - n) < 0.005).length;
  if (cands.length) {
    const top = Math.max(...cands.map((c) => c.sc));
    // Among the best-labeled amounts, the one printed most often (total, card charge...), then the biggest.
    const best = cands.filter((c) => c.sc === top).sort((a, b) => seen(b.n) - seen(a.n) || b.n - a.n)[0];
    out.total = best.n; out.totalConf = top + (seen(best.n) > 1 ? 1 : 0); if (best.neg) out.isReturn = true;
    // Restaurants: if a tip was added and a charged amount equals total + tip, that's what was paid.
    const tipLine = UL.find((l) => /\bTIP\b|GRATUITY/.test(l) && !/SUGGEST|GUIDE|%/.test(l));
    const tip = tipLine ? (amountsIn(tipLine)[0] || {}).n : null;
    if (tip > 0) {
      const withTip = cands.find((c) => Math.abs(c.n - (out.total + tip)) < 0.015);
      if (withTip) out.total = withTip.n;
    }
  } else if (allAmts.length) {
    out.total = Math.max(...allAmts.map((x) => x.n)); out.totalConf = 1;
  }
  // Subtotal + tax = total is the surest sign.
  const subLine = UL.find((l) => SUB_WORD.test(l) && amountsIn(l).length);
  const taxLine = UL.find((l) => /TAX|T[FA]X:/.test(l) && !SUB_WORD.test(l) && !/EXEMPT/.test(l) && amountsIn(l).length);
  if (subLine && taxLine) {
    const sub = amountsIn(subLine).pop().n, tax = amountsIn(taxLine).pop().n;
    const hit = allAmts.find((x) => Math.abs(x.n - (sub + tax)) < 0.011);
    if (hit && !(out.totalConf >= 4 && out.total > hit.n)) { out.total = hit.n; out.totalConf = 6; }
  }
  // A total smaller than one of the items can't be right (a digit was probably lost): mark it doubtful so the reader looks again.
  // (Item lines are the ones with a long product number. Skipped when the total was printed, and read, the same way twice.)
  const itemMax = Math.max(0, ...UL.filter((l) => /\d{5,}/.test(l) && !score(l) && !SUB_WORD.test(l) && !/TAX|SAV|DISC|CHANGE|CASH|POINT|%|REWARD|AUTH|REF|TRANS|AID/.test(l))
    .flatMap(amountsIn).filter((x) => !x.neg && x.n < 100000).map((x) => x.n));
  if (out.total != null && out.total < itemMax - 0.01 && out.totalConf < 5) out.totalConf = Math.min(out.totalConf, 2);
  // Same for a total below the subtotal.
  const subAmt = subLine ? amountsIn(subLine).pop().n : null;
  if (out.total != null && subAmt != null && out.total < subAmt - 0.01 && out.totalConf < 5) out.totalConf = Math.min(out.totalConf, 2);
  if (/\bRETURN|REFUND\b/.test(U) && /(-\s*\$?\s*\d+[.,]\d{2}|\d[.,]\d{2}\s*-)/.test(U)) out.isReturn = true;

  // --- vendor ---
  for (const [re, name] of [...STORE_SIGNS, ...VENDOR_ALIASES]) if (re.test(U)) { out.vendor = name; out.vendorSure = true; break; }
  if (!out.vendor) {
    // Any other vendor you've used before, if its name appears near the top of the receipt.
    const top = UL.slice(0, 12).join(' ').replace(/[^A-Z0-9]/g, '');
    const taken = new Set([...STORE_SIGNS, ...VENDOR_ALIASES].map((x) => lc(x[1])));
    const known = vendorNames().filter((v) => !taken.has(lc(v)) && v.replace(/[^A-Za-z0-9]/g, '').length >= 5);
    out.vendor = known.find((v) => top.includes(v.toUpperCase().replace(/[^A-Z0-9]/g, '')));
    if (out.vendor) out.vendorSure = true;
  }
  if (!out.vendor) {
    // Unknown store: the first line near the top that looks like words (not smudges). Leave blank rather than guess from noise.
    const looksLikeName = (l) => {
      const words = l.replace(/[^A-Za-z&' ]/g, ' ').split(/\s+/).filter(Boolean);
      const letters = words.join('').length;
      return letters >= 5 && words.filter((w) => w.length >= 3).length * 2 >= words.length && letters / l.replace(/\s/g, '').length >= 0.75 &&
        !/WELCOME|RECEIPT|THANK|CUSTOMER|COPY|STORE\s*#|FEEDBACK|SURVEY/i.test(l);
    };
    const first = lines.slice(0, 6).find(looksLikeName);
    if (first) out.vendor = titleCase(first.replace(/[^A-Za-z0-9&' .-]/g, '').trim()).slice(0, 40);
  }

  // --- card ---
  if (/AMEX|AMERICAN\s*EXP/.test(U)) out.card = 'Amex';
  else if (/MASTER\s*CARD|MASTERCRD/.test(U)) out.card = 'MC'; // not a bare "MC": smudges read as that
  else if (/\bVISA\b/.test(U)) out.card = 'Visa';
  return out;
}

/* Sharpest look for the reader: the photo resized so the print is big enough (about 2700 px on the long side),
   then each pixel compared with its neighborhood, so shadows and faded print turn into clean black on white. */
async function prepSharp(blob, longSide = 2700) {
  const img = await blobToImage(blob);
  const scale = Math.min(2.5, longSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
  return adaptiveBW(c, g);
}
function adaptiveBW(c, g) {
  const px = g.getImageData(0, 0, c.width, c.height); const d = px.data;
  const W = c.width, H = c.height, n = W * H, Y = new Float32Array(n);
  for (let i = 0; i < n; i++) Y[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  const S = new Uint32Array((W + 1) * (H + 1)); // running sums (whole numbers, to save phone memory on big images)
  for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) { s += Y[y * W + x] | 0; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + s; } }
  const r = Math.max(8, Math.round(W / 30));
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H - 1, y + r);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W - 1, x + r);
      const sum = S[(y1 + 1) * (W + 1) + x1 + 1] - S[y0 * (W + 1) + x1 + 1] - S[(y1 + 1) * (W + 1) + x0] + S[y0 * (W + 1) + x0];
      const v = Y[y * W + x] < (sum / ((x1 - x0 + 1) * (y1 - y0 + 1))) * 0.85 ? 0 : 255;
      const o = (y * W + x) * 4; d[o] = d[o + 1] = d[o + 2] = v;
    }
  }
  g.putImageData(px, 0, 0);
  return c;
}

/* ---------------- images ---------------- */
function blobToImage(blob) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(blob); const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not open that image')); };
    img.src = url;
  });
}
async function compressPhoto(file) {
  const img = await blobToImage(file);
  const scale = Math.min(1, 1800 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob((b) => res(b || file), 'image/jpeg', 0.75));
}
const urlCache = new Map();
async function photoURL(photoId) {
  if (!photoId) return null;
  if (urlCache.has(photoId)) return urlCache.get(photoId);
  const p = await getOne('photos', photoId);
  if (!p) return null;
  const u = URL.createObjectURL(p.blob); urlCache.set(photoId, u); return u;
}
function photoName(r) {
  const amt = r.total != null ? ' ' + (r.isReturn ? '-' : '') + Number(r.total).toFixed(2) : '';
  return `${r.date || 'no-date'} ${r.vendor || 'receipt'}${amt}`.replace(/[\\/:*?"<>|]+/g, '').trim() + '.jpg';
}
async function photoFiles(rs) {
  const files = []; const used = new Set();
  for (const r of rs) {
    if (!r.photoId) continue;
    const p = await getOne('photos', r.photoId); if (!p) continue;
    let name = photoName(r); let k = 2;
    while (used.has(name)) name = photoName(r).replace(/\.jpg$/, ` (${k++}).jpg`);
    used.add(name);
    files.push(new File([p.blob], name, { type: 'image/jpeg' }));
  }
  return files;
}
async function shareFiles(files) {
  if (!files.length) return toast('No photos to save.');
  try {
    if (navigator.canShare && navigator.canShare({ files })) { await navigator.share({ files }); return; }
  } catch (e) { if (e.name === 'AbortError') return; console.warn(e); }
  for (const f of files) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
}

/* ---------------- navigation ---------------- */
const TITLES = { receipts: 'Receipts', edit: 'Receipt', excel: 'To Excel', settings: 'Settings' };
function show(view) {
  state.view = view;
  for (const v of ['receipts', 'edit', 'excel', 'settings']) $('#view-' + v).hidden = v !== view;
  $('#title').textContent = TITLES[view];
  $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.view === view || (view === 'edit' && b.dataset.view === 'receipts')));
  if (view === 'receipts') renderReceipts();
  if (view === 'excel') renderExcel();
  if (view === 'settings') renderSettings();
  updateBadge();
  window.scrollTo(0, 0);
}
function updateBadge() {
  const n = readyReceipts().length; const b = $('#ready-count');
  b.hidden = !n; b.textContent = n;
}

/* ---------------- receipts list ---------------- */
function receiptCard(r) {
  const ls = r.lines || [];
  const sub = ls.length > 1 ? `Split: ${ls.map((l) => l.company).filter(Boolean).join(', ')}` : [ls[0]?.company, ls[0]?.type].filter(Boolean).join(' · ');
  const amt = r.total != null ? (r.isReturn ? -1 : 1) * r.total : null;
  return `<div class="rcpt" data-id="${esc(r.id)}">
    ${r.photoId ? `<img data-photo="${esc(r.photoId)}" alt="">` : '<div class="noimg">🧾</div>'}
    <div class="info"><div class="l1">${esc(r.vendor || 'Unknown vendor')}</div>
      <div class="l2">${esc(niceDate(r.date))} · ${esc(sub)}</div>
      ${ls[0]?.comments && ls.length === 1 ? `<div class="l2">${esc(ls[0].comments)}</div>` : ''}</div>
    <div class="amt"><span class="${amt < 0 ? 'neg' : ''}">${money(amt)}</span>
      <small class="${r.sentAt ? 'tag-sent' : 'tag-ready'}">${r.sentAt ? '✓ Sent' : 'Not sent'}</small></div></div>`;
}
function renderReceipts() {
  const n = readyReceipts().length;
  $('#ready-banner').innerHTML = n ? `<div class="banner" id="go-excel"><b>${n} receipt${n === 1 ? '' : 's'} not in the spreadsheet yet</b>Tap here, or the To Excel tab, to send them to Excel.</div>` : '';
  const go = $('#go-excel'); if (go) go.onclick = () => show('excel');
  const list = $('#receipt-list');
  if (!state.receipts.length) {
    $('#search').hidden = true;
    list.innerHTML = `<div class="empty"><p><b>No receipts yet.</b></p><ol>
      <li>Tap <b>Snap a receipt</b> and take a photo.</li>
      <li>Check the date, vendor and total it read, pick the <b>Type</b> and <b>Company</b>, and tap <b>Save</b>.</li>
      <li>When you're ready, open <b>To Excel</b> and tap <b>Send to Excel</b>.</li></ol></div>`;
    return;
  }
  $('#search').hidden = false;
  const q = lc($('#search').value);
  const match = (r) => !q || [r.vendor, r.paidWith, money(r.total), ...(r.lines || []).flatMap((l) => [l.type, l.company, l.comments])].some((x) => lc(x).includes(q));
  const rs = state.receipts.filter(match);
  const desc = (a, b) => -sortByDate(a, b);
  const ready = rs.filter((r) => !r.sentAt).sort(desc);
  const sent = rs.filter((r) => r.sentAt).sort(desc);
  let html = '';
  if (ready.length) html += `<div class="grp-head"><span>Not in spreadsheet yet</span></div>` + ready.map(receiptCard).join('');
  let lastM = null; let shown = 0;
  for (const r of sent) {
    if (!q && shown >= 150) { html += `<p class="muted small">Showing the newest 150. Search to find older ones.</p>`; break; }
    const M = (r.date || '').slice(0, 7);
    if (M !== lastM) { const [y, mo] = M.split('-'); html += `<div class="grp-head"><span>${M ? new Date(+y, +mo - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : 'No date'}</span></div>`; lastM = M; }
    html += receiptCard(r); shown++;
  }
  list.innerHTML = html || '<p class="muted">Nothing matches.</p>';
  for (const img of $$('img[data-photo]', list)) photoURL(img.dataset.photo).then((u) => { if (u) img.src = u; });
  $$('.rcpt', list).forEach((el) => el.addEventListener('click', () => openEdit(state.receipts.find((r) => r.id === el.dataset.id))));
}

/* ---------------- edit / add receipt ---------------- */
let pendingPhoto = null; // Blob not yet saved
function fillSelect(sel, items, chosen, blankLabel, newLabel) {
  const all = [...items];
  if (chosen && !all.some((x) => x === chosen)) all.push(chosen);
  sel.innerHTML = `<option value="">${esc(blankLabel)}</option>` + all.map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join('') +
    (newLabel ? `<option value="__new">${esc(newLabel)}</option>` : '');
  sel.value = chosen || '';
}
function fillPaid(chosen) {
  const sel = $('#edit-form').paidWith; const items = lists().paidWith;
  const all = [...items]; if (chosen && !all.includes(chosen)) all.push(chosen);
  sel.innerHTML = `<option value="">(leave blank)</option>` + all.map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join('');
  sel.value = chosen || '';
}
let ocrOriginal = null; // the full-size camera photo, kept while editing so the reader gets every detail
async function openEdit(r, photoBlob, original, pdfText) {
  const isNew = !r;
  ocrOriginal = original || null;
  r = r || { id: uid(), date: todayStr(), paidWith: state.settings.lastPaid ?? 'Amex', lines: [{ type: '', company: '', comments: '' }] };
  state.editing = { ...r, isNew, lines: (r.lines && r.lines.length ? r.lines : [{}]).map((l) => ({ ...l, _auto: {} })) };
  pendingPhoto = photoBlob || null;
  const f = $('#edit-form');
  f.reset();
  $$('input,select', f).forEach((i) => i.classList.remove('auto', 'missing'));
  f.date.value = r.date || '';
  f.total.value = r.total != null ? Number(r.total).toFixed(2) : '';
  f.vendor.value = r.vendor || '';
  f.isReturn.checked = !!r.isReturn;
  fillPaid(r.paidWith);
  $('#dl-vendors').innerHTML = vendorNames().map((v) => `<option value="${esc(v)}">`).join('');
  renderLines();
  $('#edit-delete').hidden = isNew;
  $('#edit-unsend').hidden = !r.sentAt;
  $('#sent-note').hidden = !r.sentAt;
  if (r.sentAt) $('#sent-note').innerHTML = `✓ Sent to the spreadsheet on ${esc(niceDate(dayStr(r.sentAt)))}. Changes made here won't change Excel. Fix the row there too, or tap <b>Mark as not in spreadsheet yet</b> to send it again.`;
  $('#ocr-status').hidden = true;
  const url = photoBlob ? URL.createObjectURL(photoBlob) : await photoURL(r.photoId);
  $('#edit-photo-wrap').hidden = !url;
  $('#edit-rescan').hidden = !url;
  $('#edit-savephoto').hidden = !url;
  if (url) $('#edit-photo').src = url;
  show('edit');
  if (photoBlob) runOcr(ocrOriginal || photoBlob, pdfText);
}
function readLines() {
  // copy what's on screen into state.editing.lines
  const e = state.editing; if (!e) return;
  $$('#lines .line').forEach((el, i) => {
    const l = e.lines[i]; if (!l) return;
    l.type = $('[data-k=type]', el).value; l.company = $('[data-k=company]', el).value; l.comments = $('[data-k=comments]', el).value;
    const a = $('[data-k=amount]', el); if (a) l.amount = a.value;
  });
}
function renderLines() {
  const e = state.editing; const box = $('#lines'); const L = lists(); const many = e.lines.length > 1;
  box.innerHTML = e.lines.map((l, i) => `<div class="line" data-i="${i}">
    ${many ? `<div class="line-head"><span>Part ${i + 1}</span>${i ? `<button type="button" class="linkbtn" data-rm="${i}">Remove</button>` : ''}</div>` : ''}
    <div class="grid2">
      <label>Type<select data-k="type"></select></label>
      <label>Company<select data-k="company"></select></label>
    </div>
    <label>Comments<input data-k="comments" placeholder="What was it for? (optional)" autocapitalize="sentences"></label>
    ${many ? (i === 0 ? `<div class="rest" data-rest></div>` : `<label>Amount ($)<input data-k="amount" inputmode="decimal" placeholder="0.00"></label>`) : ''}
  </div>`).join('') + (many ? '<div class="split-sum" id="split-sum"></div>' : '');
  $$('.line', box).forEach((el, i) => {
    const l = e.lines[i];
    const t = $('[data-k=type]', el), c = $('[data-k=company]', el);
    fillSelect(t, L.types, l.type, 'Choose type…', '＋ New type…');
    fillSelect(c, L.companies, l.company, 'Choose company…', '＋ New company…');
    t.classList.toggle('auto', !!l._auto.type); c.classList.toggle('auto', !!l._auto.company);
    $('[data-k=comments]', el).value = l.comments || '';
    const a = $('[data-k=amount]', el); if (a) a.value = l.amount ?? '';
    for (const [sel, kind, word] of [[t, 'types', 'type'], [c, 'companies', 'company']]) {
      sel.addEventListener('change', async () => {
        sel.classList.remove('auto', 'missing'); l._auto[word] = false;
        if (sel.value === '__new') {
          const v = (prompt(`New ${word} name (spell it the way you want it in Excel):`) || '').trim();
          if (v) { await addToList(kind, v); l[word] = v; } else l[word] = '';
          readLines(); l[word] = v || ''; renderLines(); return;
        }
        l[word] = sel.value;
      });
    }
  });
  $$('[data-rm]', box).forEach((b) => b.addEventListener('click', () => { readLines(); e.lines.splice(+b.dataset.rm, 1); renderLines(); }));
  box.oninput = () => { readLines(); updateSplit(); };
  updateSplit();
}
function updateSplit() {
  const e = state.editing; if (!e || e.lines.length < 2) return;
  const total = num($('#edit-form').total.value);
  const others = e.lines.slice(1).reduce((s, l) => s + (num(l.amount) || 0), 0);
  const rest = total == null ? null : round2(total - others);
  const restEl = $('#lines [data-rest]');
  if (restEl) restEl.innerHTML = total == null ? 'Amount: the rest (enter the total first)' : `Amount: the rest, <span class="${rest < 0 ? 'neg' : ''}">${money(rest)}</span>`;
  const s = $('#split-sum');
  s.className = 'split-sum' + (rest != null && rest < 0 ? ' bad' : '');
  s.textContent = rest != null && rest < 0 ? `The parts add up to more than the total (${money(total)}).` : `${e.lines.length} rows will go into the spreadsheet, adding up to ${money(total)}.`;
}
function applyVendorDefaults(force) {
  const e = state.editing; const f = $('#edit-form'); if (!e) return;
  readLines();
  const d = vendorDefaults(f.vendor.value.trim()); const l = e.lines[0];
  if (!d) return;
  if (d.type && (force || !l.type || l._auto.type)) { l.type = d.type; l._auto.type = true; }
  if (d.company && (force || !l.company || l._auto.company)) { l.company = d.company; l._auto.company = true; }
  renderLines();
}
/* Reads the photo up to four ways and keeps the surest answer for each field.
   Look 1: enlarged, shadows evened out, read as one block of text (best for store receipts).
   Look 2: the same, larger still (small or faint print). Looks 3 and 4: the older ways, which suit some other receipts.
   It stops as soon as the date, total and store are all sure. */
async function readReceipt(worker, blob, keepGoing) {
  const looks = [
    async () => { await worker.setParameters({ tessedit_pageseg_mode: '6' }); return prepSharp(blob, 2700); },
    async () => { await worker.setParameters({ tessedit_pageseg_mode: '6' }); return prepSharp(blob, 3600); },
    async () => { await worker.setParameters({ tessedit_pageseg_mode: '3' }); return prepForOcr(blob, true, true); },
    async () => { await worker.setParameters({ tessedit_pageseg_mode: '3' }); return prepForOcr(blob); },
  ];
  const texts = []; let p = null;
  try {
    for (let i = 0; i < looks.length; i++) {
      if (i && !keepGoing()) return null;
      texts.push((await worker.recognize(await looks[i]())).data.text);
      const q = parseReceipt(texts[i]);
      if (!p) p = q;
      else {
        if (!p.date && q.date) p.date = q.date;
        if (q.totalConf > p.totalConf) { p.total = q.total; p.totalConf = q.totalConf; p.isReturn = p.isReturn || q.isReturn; }
        if (q.vendor && (!p.vendor || (q.vendorSure && !p.vendorSure))) { p.vendor = q.vendor; p.vendorSure = q.vendorSure; }
        if (!p.card && q.card) p.card = q.card;
      }
      if (p.date && p.totalConf >= 4 && p.vendorSure) break;
    }
  } finally { await worker.setParameters({ tessedit_pageseg_mode: '3' }).catch(() => {}); }
  return { p, texts };
}
async function runOcr(blob, pdfText) {
  const st = $('#ocr-status');
  st.hidden = false; st.className = 'ocr-status'; st.textContent = 'Reading the receipt on your phone… (the first time takes longer)';
  try {
    const editingId = state.editing && state.editing.id;
    let res = null;
    // A digital PDF already contains its text: use it as is (exact, nothing to guess). Scanned PDFs have none, so they're read like a photo.
    if (pdfText) {
      const p = parseReceipt(pdfText);
      if (p.total != null || p.date) res = { p: { ...p, totalConf: Math.max(p.totalConf, p.totalConf >= 3 ? 4 : p.totalConf) }, texts: [pdfText] };
    }
    if (!res) {
      if (typeof Tesseract === 'undefined') throw new Error('Reader not loaded');
      let phase = 'Reading the receipt';
      const worker = await getOcrWorker((m) => {
        if (m.status === 'recognizing text') st.textContent = `${phase}… ${Math.round(m.progress * 100)}%`;
        else if (m.status) st.textContent = 'Getting ready to read… ' + (m.progress ? Math.round(m.progress * 100) + '%' : '');
      });
      res = await readReceipt(worker, blob, () => { phase = 'Taking a closer look'; return !!state.editing && state.editing.id === editingId; });
    }
    if (!res || !state.editing || state.editing.id !== editingId) return;
    const { p, texts } = res;
    state.editing.ocrText = texts.join('\n----\n');
    const f = $('#edit-form'); const got = [];
    const setF = (name, val, label) => { if (val == null || val === '') return; f[name].value = val; f[name].classList.add('auto'); got.push(label); };
    if (p.date) setF('date', p.date, 'date');
    // A total that contradicts the receipt (smaller than an item or the subtotal) is left blank rather than guessed.
    if (p.total != null && p.totalConf === 2) p.total = null;
    if (p.total != null) setF('total', p.total.toFixed(2), 'total');
    if (p.vendor) { setF('vendor', canonicalVendor(p.vendor), 'vendor'); applyVendorDefaults(false); }
    if (p.isReturn) { f.isReturn.checked = true; got.push('return'); }
    if (p.card && lists().paidWith.includes(p.card) && f.paidWith.value !== p.card) {
      // Only switch the card if the receipt clearly names a different one.
      fillPaid(p.card); f.paidWith.classList.add('auto'); got.push('card');
    }
    updateSplit();
    const unsure = [];
    if (p.totalConf < 4) { f.total.classList.add('missing'); unsure.push('total'); }
    if (p.vendor && !p.vendorSure) { f.vendor.classList.add('missing'); unsure.push('vendor'); }
    st.className = 'ocr-status ' + (got.length && !unsure.length ? 'done' : 'err');
    st.textContent = got.length
      ? `Filled in: ${got.join(', ')} (shaded blue). ` + (unsure.length
        ? `⚠ The ${unsure.join(' and ')} ${unsure.length > 1 ? 'were' : 'was'} hard to read (outlined in orange): please ${f.total.value ? 'check' : 'type'} ${unsure.length > 1 ? 'them' : 'it'} from the photo. `
        : 'Check them against the photo. ') + "Then pick the Type and Company if they're not right."
      : "Couldn't read this one. Type the details in by hand. Tip: lay the receipt flat in good light, without shadows.";
  } catch (e) {
    console.error(e);
    st.className = 'ocr-status err';
    st.textContent = 'The receipt reader is not available right now (' + e.message + '). You can type the details in by hand.';
  }
}
async function saveEdit(ev) {
  ev.preventDefault();
  const f = $('#edit-form'); const e = state.editing; if (!e) return;
  readLines();
  const total = num(f.total.value);
  const vendor = canonicalVendor(f.vendor.value.trim());
  if (!f.date.value) return toast('Please enter the date.');
  if (total == null) return toast('Please enter the total.');
  if (!vendor) return toast('Please enter the vendor.');
  let missing = false;
  $$('#lines .line').forEach((el, i) => {
    const l = e.lines[i];
    for (const k of ['type', 'company']) { const s = $(`[data-k=${k}]`, el); const bad = !l[k] || l[k] === '__new'; s.classList.toggle('missing', bad); if (bad) missing = true; }
  });
  if (missing) return toast('Please pick a Type and Company.');
  const r = {
    id: e.id, createdAt: e.createdAt || Date.now(), updatedAt: Date.now(),
    date: f.date.value, vendor, total: round2(Math.abs(total)), isReturn: f.isReturn.checked || total < 0,
    paidWith: f.paidWith.value,
    lines: e.lines.map((l) => ({ type: l.type, company: l.company, comments: (l.comments || '').trim(), ...(l.amount != null ? { amount: num(l.amount) } : {}) })),
    photoId: e.photoId || null, ocrText: e.ocrText || null, sentAt: e.sentAt || null, batch: e.batch || null, sendRev: e.sendRev || 0,
  };
  if (r.lines.length > 1) {
    if (r.lines.slice(1).some((l) => !(l.amount > 0))) return toast('Enter an amount for each extra part.');
    if (lineAmounts(r)[0] < 0) return toast('The parts add up to more than the total.');
  } else delete r.lines[0].amount;
  const dup = state.receipts.find((x) => x.id !== r.id && x.date === r.date && lc(x.vendor) === lc(r.vendor) && x.total === r.total);
  if (dup && !confirm('You already have a receipt from this vendor for the same date and amount. Save anyway?')) return;
  if (pendingPhoto) {
    const pid = r.photoId || uid();
    await putOne('photos', { id: pid, blob: pendingPhoto });
    urlCache.delete(pid);
    r.photoId = pid; pendingPhoto = null;
  }
  await putOne('receipts', r);
  await setSetting('lastPaid', r.paidWith);
  const i = state.receipts.findIndex((x) => x.id === r.id);
  if (i >= 0) state.receipts[i] = r; else state.receipts.push(r);
  state.editing = null;
  toast(e.isNew ? 'Saved. It will be in the next send to Excel.' : 'Saved');
  show('receipts');
}
async function deleteEdit() {
  const e = state.editing; if (!e) return;
  if (!confirm('Delete this receipt and its photo?' + (e.sentAt ? ' (Its row stays in Excel.)' : ''))) return;
  await delOne('receipts', e.id);
  if (e.photoId) await delOne('photos', e.photoId);
  state.receipts = state.receipts.filter((r) => r.id !== e.id);
  state.editing = null; toast('Deleted'); show('receipts');
}
async function unsendEdit() {
  const e = state.editing; if (!e) return;
  const r = state.receipts.find((x) => x.id === e.id); if (!r) return;
  if (!confirm('Move this receipt back to "not in spreadsheet yet", so it is added again next time? Only do this if its row is not in Excel (or you deleted it there).')) return;
  // A new sendRev tells the PC helper this is on purpose, so it adds the receipt again instead of skipping it.
  r.sentAt = null; r.batch = null; r.sendRev = (r.sendRev || 0) + 1; await putOne('receipts', r);
  state.editing = null; toast('Will be sent next time'); show('receipts');
}
async function onPhotoChosen(ev) {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try { openEdit(null, await compressPhoto(file), file); } catch (e) { toast(e.message); }
}

/* ---------------- PDF receipts (pdf.js, on the phone) ---------------- */
let pdfjsP = null;
function loadPdfJs() {
  if (!pdfjsP) pdfjsP = import(new URL('pdf/pdf.min.mjs', location.href).href).then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = new URL('pdf/pdf.worker.min.mjs', location.href).href;
    return lib;
  }).catch((e) => { pdfjsP = null; throw e; });
  return pdfjsP;
}
/* The PDF's own text, rebuilt into lines the way it looks on the page (pieces on the same row joined left to right). */
async function pdfPageLines(page) {
  const tc = await page.getTextContent();
  const rows = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const x = it.transform[4], y = it.transform[5], h = Math.abs(it.transform[3]) || 8;
    let row = rows.find((r) => Math.abs(r.y - y) <= Math.max(2, h * 0.4));
    if (!row) { row = { y, parts: [] }; rows.push(row); }
    row.parts.push({ x, s: it.str });
  }
  return rows.sort((a, b) => b.y - a.y).map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.s.trim()).join(' '));
}
/* Pictures of the first pages stacked into one tall image: for the receipt photo, and for reading scanned PDFs. */
async function pdfImage(doc, pages, width) {
  const canvases = [];
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i);
    const v1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: width / v1.width });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    // 'print' draws straight through; the default waits for screen refreshes, which stop if the app goes to the background.
    await page.render({ canvasContext: g, viewport: vp, intent: 'print' }).promise;
    canvases.push(c);
  }
  const out = document.createElement('canvas');
  out.width = Math.round(width); out.height = Math.min(16000, canvases.reduce((s, c) => s + c.height, 0));
  const g = out.getContext('2d'); let y = 0;
  for (const c of canvases) { g.drawImage(c, 0, y); y += c.height; }
  return new Promise((res) => out.toBlob(res, 'image/jpeg', 0.85));
}
async function onPdfChosen(ev) {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  if (file.type.startsWith('image/')) return onPhotoChosen({ target: { files: [file], value: '' } });
  toast('Opening the PDF…', 8000);
  try {
    const lib = await loadPdfJs();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    const pages = Math.min(doc.numPages, 3); // receipts and order pages: the first 3 pages hold everything we need
    let lines = [];
    for (let i = 1; i <= pages; i++) lines = lines.concat(await pdfPageLines(await doc.getPage(i)));
    const text = lines.filter((l) => !/^https?:|^\s*\d+\/\d+\s*$/i.test(l)).join('\n'); // drop browser print headers/footers
    const photo = await pdfImage(doc, pages, 1200);
    const forReader = /[A-Za-z]{3}/.test(text) ? null : await pdfImage(doc, pages, 2400);
    doc.destroy();
    $('#toast').hidden = true;
    openEdit(null, photo, forReader, /[A-Za-z]{3}/.test(text) ? text : null);
  } catch (e) {
    console.error(e);
    toast("Couldn't open that PDF (" + e.message + ').', 5000);
  }
}

/* ---------------- To Excel ---------------- */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall back below */ }
  const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', '');
  ta.style.position = 'fixed'; ta.style.top = '-1000px'; document.body.appendChild(ta);
  ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove(); return ok;
}
/* The file the PC helper picks up from the OneDrive "Receipts Inbox" folder. Each receipt carries its ID, so the
   helper can tell when one was already added. */
function excelFile(rs) {
  const d = new Date();
  const data = { app: 'powers-receipts', kind: 'itemize-rows', version: 1, sent: d.toISOString(),
    receipts: rs.map((r) => ({ id: r.id, rev: r.sendRev || 0, rows: rowsFor(r) })) };
  const name = `Receipts for Excel ${todayStr()} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.json`;
  return new File([JSON.stringify(data, null, 1)], name, { type: 'application/json' });
}
async function markSent(ids) {
  const now = Date.now(); const batch = 'b' + now;
  for (const id of ids) {
    const r = state.receipts.find((x) => x.id === id);
    if (r && !r.sentAt) { r.sentAt = now; r.batch = batch; await putOne('receipts', r); }
  }
  state.copied = null;
}
async function sendToExcel() {
  const rs = readyReceipts(); if (!rs.length) return;
  const file = excelFile(rs);
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch (e) {
      // Closing the share sheet without saving: leave everything in the waiting list.
      return toast(e.name === 'AbortError' ? 'Not sent. The receipts are still waiting here.' : "Couldn't open the share menu: " + e.message, 4000);
    }
  } else await shareFiles([file]); // on a computer: an ordinary download
  await markSent(rs.map((r) => r.id));
  toast('Sent. Your PC will add ' + (rs.length === 1 ? 'it' : 'them') + ' to Itemize.', 4000); renderExcel(); updateBadge();
}
function rowsTable(rows) {
  const tot = round2(rows.reduce((s, x) => s + x.amount, 0));
  return `<div class="tablewrap"><table class="rows"><thead><tr><th>Date</th><th>Vendor</th><th>Type</th><th>Company</th><th class="n">Amount</th><th>Comments</th><th>Payment Type</th></tr></thead><tbody>` +
    rows.map((x) => `<tr><td>${esc(usDate(x.date))}</td><td>${esc(x.vendor)}</td><td>${esc(x.type)}</td><td>${esc(x.company)}</td><td class="n ${x.amount < 0 ? 'neg' : ''}">${x.amount.toFixed(2)}</td><td>${esc(x.comments)}</td><td>${esc(x.paid)}</td></tr>`).join('') +
    `</tbody><tfoot><tr><td colspan="4">Total</td><td class="n">${tot.toFixed(2)}</td><td colspan="2"></td></tr></tfoot></table></div>`;
}
function batches() {
  const m = new Map();
  for (const r of state.receipts) if (r.sentAt) {
    const k = r.batch || dayStr(r.sentAt);
    if (!m.has(k)) m.set(k, { id: k, at: r.sentAt, rs: [] });
    const b = m.get(k); b.rs.push(r); b.at = Math.max(b.at, r.sentAt);
  }
  return [...m.values()].sort((a, b) => b.at - a.at);
}
function renderExcel() {
  const el = $('#excel'); const ready = readyReceipts();
  const rows = ready.flatMap(rowsFor);
  let html = '';
  if (ready.length) {
    const c = state.copied;
    html += `<div class="card"><h2>Ready for your spreadsheet</h2>
      <p class="muted">${ready.length} receipt${ready.length === 1 ? '' : 's'}, ${rows.length} row${rows.length === 1 ? '' : 's'} for the <b>Itemize</b> sheet.</p>
      ${rowsTable(rows)}
      <div class="btn-row"><button class="btn primary big" id="send-excel" type="button">📤 Send to Excel</button></div>
      <p class="muted small">Save the file to the <b>Receipts Inbox</b> folder in OneDrive. Your PC adds the rows to Itemize the next time it's on and the spreadsheet is closed.</p>
      <details ${c ? 'open' : ''}><summary>Copy and paste instead</summary>
      <div class="btn-row"><button class="btn" id="copy-rows" type="button">📋 Copy rows for Excel</button></div>
      ${c ? `<div class="copied"><b>✅ Copied ${c.rows} row${c.rows === 1 ? '' : 's'}.</b><ol class="steps">
        <li>Open <b>Powers Real Estate Expenses - 2026</b> → <b>Itemize</b> sheet.</li>
        <li>Click the cell in <b>column A</b> of the first empty row at the bottom.</li>
        <li>Paste (Ctrl+V on the PC, or tap the cell → Paste on the phone).</li>
        <li>Check the rows look right, then come back here:</li></ol>
        <div class="btn-row"><button class="btn good" id="mark-done" type="button">✔ Done, they're in the spreadsheet</button></div></div>` : `
      <p class="muted small">Copies the rows in the same column order as your sheet (Date, Vendor, Type, Company, Amount, Comments, then Payment Type in column I). You then paste them into Excel.</p>`}
      </details>
      <details><summary>Other options</summary>
        <div class="btn-row"><button class="btn" id="share-csv" type="button">📄 Share as a CSV file</button>
        <button class="btn" id="ready-photos" type="button">🖼️ Save these photos</button></div>
        <p class="muted small">The CSV file opens in Excel too: copy its rows from there. "Save these photos" lets you put the receipt pictures in Files or OneDrive (for example your Powers Real Estate folder), named by date, vendor and amount.</p>
      </details></div>`;
  } else {
    html += `<div class="card"><h2>Nothing waiting</h2><p class="muted">Every saved receipt has been sent to the spreadsheet. New receipts show up here until you send them.</p></div>`;
  }
  const bs = batches().slice(0, 15);
  if (bs.length) {
    html += `<div class="card"><h2>Already sent to the spreadsheet</h2>` + bs.map((b, i) => {
      const tot = round2(b.rs.flatMap(rowsFor).reduce((s, x) => s + x.amount, 0));
      return `<div class="hist"><div><b>${esc(niceDate(dayStr(b.at)))}</b><br><span class="muted small">${b.rs.length} receipt${b.rs.length === 1 ? '' : 's'} · ${money(tot)}</span></div>
        <div class="btn-row" style="margin:0"><button class="btn" data-bcopy="${i}" type="button">Copy again</button><button class="btn" data-bphoto="${i}" type="button">Photos</button><button class="btn" data-bundo="${i}" type="button">Undo</button></div></div>`;
    }).join('') + `<p class="muted small">"Undo" puts those receipts back in the waiting list. Only use it if the rows didn't make it into Excel.</p></div>`;
  }
  el.innerHTML = html;
  const on = (id, fn) => { const b = $('#' + id); if (b) b.addEventListener('click', fn); };
  on('send-excel', sendToExcel);
  on('copy-rows', async () => {
    const rs = readyReceipts(); const rws = rs.flatMap(rowsFor);
    if (!(await copyText(rowsToTSV(rws)))) return toast("Couldn't copy. Try 'Share as a CSV file' instead.", 4000);
    state.copied = { ids: rs.map((r) => r.id), rows: rws.length };
    renderExcel(); toast('Copied. Now paste into Excel.');
  });
  on('mark-done', async () => {
    const c = state.copied; if (!c) return;
    await markSent(c.ids);
    toast(`Marked ${c.ids.length} receipt${c.ids.length === 1 ? '' : 's'} as in the spreadsheet`); renderExcel(); updateBadge();
  });
  on('share-csv', async () => {
    const rs = readyReceipts();
    await shareFiles([new File(['﻿' + rowsToCSV(rs.flatMap(rowsFor))], `Receipts for Itemize ${todayStr()}.csv`, { type: 'text/csv' })]);
    state.copied = { ids: rs.map((r) => r.id), rows: rs.flatMap(rowsFor).length }; renderExcel();
  });
  on('ready-photos', async () => shareFiles(await photoFiles(readyReceipts())));
  $$('[data-bcopy]', el).forEach((b) => b.addEventListener('click', async () => {
    const rs = bs[+b.dataset.bcopy].rs.sort(sortByDate);
    toast((await copyText(rowsToTSV(rs.flatMap(rowsFor)))) ? 'Copied again' : "Couldn't copy");
  }));
  $$('[data-bphoto]', el).forEach((b) => b.addEventListener('click', async () => shareFiles(await photoFiles(bs[+b.dataset.bphoto].rs.sort(sortByDate)))));
  $$('[data-bundo]', el).forEach((b) => b.addEventListener('click', async () => {
    const g = bs[+b.dataset.bundo];
    if (!confirm(`Move these ${g.rs.length} receipts back to "not in spreadsheet yet"? Only do this if their rows are not in Excel.`)) return;
    for (const r of g.rs) { r.sentAt = null; r.batch = null; await putOne('receipts', r); }
    renderExcel(); updateBadge();
  }));
}

/* ---------------- settings ---------------- */
function renderSettings() {
  const L = lists();
  $('#list-types').value = L.types.join('\n');
  $('#list-companies').value = L.companies.join('\n');
  $('#list-paidWith').value = L.paidWith.join('\n');
  $('#version').textContent = 'Version ' + APP_VERSION;
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then((e) => {
    $('#storage-info').textContent = `${state.receipts.length} receipts stored, using about ${(e.usage / 1048576).toFixed(1)} MB on this phone.` +
      (state.settings.lastBackup ? ` Last backup: ${niceDate(state.settings.lastBackup)}.` : ' No backup made yet.');
  });
}
async function saveLists() {
  const read = (id) => [...new Set($(id).value.split('\n').map((s) => s.trim()).filter(Boolean))];
  const l = { types: read('#list-types'), companies: read('#list-companies'), paidWith: read('#list-paidWith') };
  if (!l.types.length || !l.companies.length) return toast('The Type and Company lists need at least one entry.');
  await setSetting('lists', l); toast('Lists saved');
}

/* ---------------- backup / restore ---------------- */
function blobToDataURL(b) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); }); }
async function dataURLToBlob(u) { return (await fetch(u)).blob(); }
async function makeBackup() {
  const withPhotos = $('#backup-photos').checked;
  toast('Preparing backup…');
  const data = { app: 'powers-receipts', version: 1, exported: new Date().toISOString(), receipts: await getAll('receipts'), settings: await getAll('settings'), photos: [] };
  if (withPhotos) for (const p of await getAll('photos')) data.photos.push({ id: p.id, data: await blobToDataURL(p.blob) });
  await shareFiles([new File([JSON.stringify(data)], `Receipts-backup-${todayStr()}.json`, { type: 'application/json' })]);
  await setSetting('lastBackup', todayStr()); renderSettings();
}
async function restoreBackup(ev) {
  const file = ev.target.files && ev.target.files[0]; ev.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'powers-receipts') throw new Error('That is not a Receipts backup file.');
    if (!confirm(`Restore ${data.receipts.length} receipts from ${niceDate(String(data.exported).slice(0, 10))}? Receipts with the same ID are replaced; nothing else is deleted.`)) return;
    for (const r of data.receipts) await putOne('receipts', r);
    for (const s of data.settings) await putOne('settings', s);
    for (const p of data.photos || []) await putOne('photos', { id: p.id, blob: await dataURLToBlob(p.data) });
    urlCache.clear();
    await loadAll(); renderSettings(); updateBadge(); toast('Backup restored');
  } catch (e) { alert('Could not restore: ' + e.message); }
}
async function cleanupOld() {
  const cutoff = Date.now() - 365 * 86400000;
  const old = state.receipts.filter((r) => r.sentAt && r.sentAt < cutoff);
  if (!old.length) return toast('Nothing older than a year to delete.');
  if (!confirm(`Delete ${old.length} receipts (and their photos) that were copied to the spreadsheet more than a year ago? This can't be undone. Their rows stay in Excel.`)) return;
  for (const r of old) { await delOne('receipts', r.id); if (r.photoId) await delOne('photos', r.photoId); }
  await loadAll(); renderSettings(); toast(`Deleted ${old.length} old receipts`);
}

/* ---------------- updates ---------------- */
let swReg = null;
async function checkForUpdate() {
  toast('Checking for updates…');
  try {
    const txt = await (await fetch('app.js?check=' + Date.now(), { cache: 'no-store' })).text();
    const latest = (txt.match(/APP_VERSION = '([^']+)'/) || [])[1];
    if (!latest) throw new Error('could not read the version');
    if (latest === APP_VERSION) { toast(`You have the latest version (${APP_VERSION}).`); return; }
    toast(`Updating to version ${latest}…`, 6000);
    // Throw away the stored copy of the app's files (never your receipts), then load fresh ones.
    if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
    if (swReg) await swReg.update().catch(() => {});
    setTimeout(() => location.reload(), 1500);
  } catch (e) {
    toast("Couldn't check for updates. Are you online?", 4000);
  }
}

/* ---------------- wire up ---------------- */
async function init() {
  await loadAll();
  $$('.tabbar button').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  $('#cam-input').addEventListener('change', onPhotoChosen);
  $('#lib-input').addEventListener('change', onPhotoChosen);
  $('#pdf-input').addEventListener('change', onPdfChosen);
  $('#manual-btn').addEventListener('click', () => openEdit(null));
  $('#search').addEventListener('input', renderReceipts);
  const f = $('#edit-form');
  f.addEventListener('submit', saveEdit);
  f.addEventListener('input', (e) => { if (e.target.name) e.target.classList.remove('auto', 'missing'); });
  f.total.addEventListener('input', updateSplit);
  f.vendor.addEventListener('change', () => applyVendorDefaults(false));
  $('#add-line').addEventListener('click', () => {
    readLines(); const e = state.editing;
    e.lines.push({ type: e.lines[0].type, company: '', comments: '', amount: '', _auto: {} });
    renderLines();
    const a = $$('#lines [data-k=amount]').pop(); if (a) a.focus();
  });
  $('#edit-cancel').addEventListener('click', () => { state.editing = null; pendingPhoto = null; show('receipts'); });
  $('#edit-delete').addEventListener('click', deleteEdit);
  $('#edit-unsend').addEventListener('click', unsendEdit);
  $('#edit-rescan').addEventListener('click', async () => {
    const blob = ocrOriginal || pendingPhoto || (state.editing?.photoId && (await getOne('photos', state.editing.photoId))?.blob);
    if (blob) runOcr(blob);
  });
  $('#edit-savephoto').addEventListener('click', async () => {
    const e = state.editing; if (!e) return;
    const blob = pendingPhoto || (e.photoId && (await getOne('photos', e.photoId))?.blob); if (!blob) return;
    const r = { ...e, date: f.date.value, vendor: f.vendor.value.trim(), total: num(f.total.value), isReturn: f.isReturn.checked };
    shareFiles([new File([blob], photoName(r), { type: 'image/jpeg' })]);
  });
  $('#edit-photo').addEventListener('click', () => { $('#viewer-img').src = $('#edit-photo').src; $('#viewer').hidden = false; });
  $('#viewer-close').addEventListener('click', () => ($('#viewer').hidden = true));
  $('#viewer').addEventListener('click', (e) => { if (e.target.id === 'viewer') $('#viewer').hidden = true; });
  $('#save-lists').addEventListener('click', saveLists);
  $('#reset-lists').addEventListener('click', async () => {
    if (!confirm('Put the Type, Company and Paid-with lists back to the ones from your spreadsheet? Entries you added will be removed from the lists (saved receipts keep them).')) return;
    await delOne('settings', 'lists'); delete state.settings.lists; renderSettings(); toast('Lists reset');
  });
  $('#backup-btn').addEventListener('click', makeBackup);
  $('#restore-input').addEventListener('change', restoreBackup);
  $('#cleanup-btn').addEventListener('click', cleanupOld);
  $('#update-btn').addEventListener('click', checkForUpdate);

  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !window.__reloading && !state.editing) { window.__reloading = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js').then((reg) => {
      swReg = reg;
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch((e) => console.warn('SW', e));
  }
  show('receipts');
}
document.addEventListener('DOMContentLoaded', init);
// exposed for testing
window.__receipts = { parseReceipt, rowsFor, rowsToTSV, rowsToCSV, vendorDefaults, lineAmounts };
