// タノムの請求CSV（請求明細の1行=1レコード）を請求書単位にまとめる
import { cleanName, nameKey } from './normalize.js';

// RFC4180 形式のCSVを読む（引用符内のカンマ・改行に対応）
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v !== ''));
}

// 規格（"750ml" "75pml" "700" "200m" "75l" など表記ゆれあり）→ ml
export function specToMl(spec) {
  const s = String(spec || '').normalize('NFKC').toLowerCase();
  const m = s.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  let v = Number(m[1]);
  if (/(^|[^m])l\b|ℓ|リットル/.test(s) && v < 10) v *= 1000; // "1.5l" "3l"
  if (v === 75) v = 750; // "75l" "75pml" などの入力ミス
  return Math.round(v);
}

const REQUIRED = ['請求番号', '請求日', '取引日', '行名', '請求数', '金額(税抜)'];

export function isTanomuCsv(text) {
  const head = text.slice(0, 500);
  return REQUIRED.every((h) => head.includes(h));
}

const num = (s) => Number(String(s ?? '').replace(/[¥,\s]/g, '')) || 0;
const pad = (d) => String(d || '').replace(/\/(\d)(?=\/|$)/g, '/0$1');

export function parseTanomuCsv(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const header = rows[0].map((h) => h.trim());
  const missing = REQUIRED.filter((h) => !header.includes(h));
  if (missing.length) throw new Error(`タノムの請求CSVではありません（${missing.join('・')} の列がありません）`);
  const col = (r, name) => r[header.indexOf(name)] ?? '';

  const byNo = new Map();
  for (const r of rows.slice(1)) {
    const no = col(r, '請求番号').trim();
    if (!no) continue;
    if (!byNo.has(no)) {
      byNo.set(no, {
        invoiceNo: no,
        invoiceDate: pad(col(r, '請求日')),
        customer: col(r, '取引先名').trim(),
        customerCode: col(r, '取引先コード').trim(),
        subject: col(r, '件名').trim(),
        status: col(r, '対応状況').trim(),
        source: 'csv',
        lines: [],
      });
    }
    const inv = byNo.get(no);
    const rawName = col(r, '行名');
    const unit = col(r, '単位').trim();
    inv.lines.push({
      id: `${no}-${inv.lines.length + 1}`,
      invoiceNo: no,
      lineNo: inv.lines.length + 1,
      date: pad(col(r, '取引日')),
      code: col(r, '商品コード').trim(),
      rawName,
      name: cleanName(rawName),
      key: nameKey(rawName),
      spec: col(r, '規格').trim(),
      specMl: specToMl(col(r, '規格')),
      qty: num(col(r, '請求数')),
      unit: /^cs$/i.test(unit) ? 'ケース' : unit,
      unitPrice: num(col(r, '単価')),
      taxRate: num(String(col(r, '税率')).replace('%', '')) || null,
      amount: num(col(r, '金額(税抜)')),
    });
  }

  // 請求額（税込）= 税率ごとの小計 + 消費税（切り捨て）。タノムの請求書PDFと同じ計算
  for (const inv of byNo.values()) {
    const byRate = new Map();
    for (const l of inv.lines) byRate.set(l.taxRate || 0, (byRate.get(l.taxRate || 0) || 0) + l.amount);
    let total = 0;
    for (const [rate, sub] of byRate) total += sub + Math.floor((sub * rate) / 100);
    inv.subtotal = inv.lines.reduce((s, l) => s + l.amount, 0);
    inv.total = total;
    inv.sumOk = true;
  }
  return [...byNo.values()].sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate) || a.invoiceNo.localeCompare(b.invoiceNo));
}
