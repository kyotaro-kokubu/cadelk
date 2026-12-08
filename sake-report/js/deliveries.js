// タノムの納品書CSV（速報）と、請求（確定）との照合
import { parseCsv, specToMl } from './csv-parser.js';
import { cleanName, nameKey } from './normalize.js';

const REQUIRED = ['納品番号', '取引先名', '納品日', '商品名', '納品数', '金額(税抜)'];
const num = (s) => Number(String(s ?? '').replace(/[¥,\s]/g, '')) || 0;
const pad = (d) => String(d || '').trim().replace(/-/g, '/').replace(/\/(\d)(?=\/|$)/g, '/0$1');

export const isTanomuDeliveryCsv = (text) => REQUIRED.every((h) => text.slice(0, 500).includes(h));

export function parseTanomuDeliveryCsv(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const header = rows[0].map((h) => h.trim());
  const missing = REQUIRED.filter((h) => !header.includes(h));
  if (missing.length) throw new Error(`タノムの納品書CSVではありません（${missing.join('・')} の列がありません）`);
  const col = (r, n) => r[header.indexOf(n)] ?? '';
  const byNo = new Map();
  for (const r of rows.slice(1)) {
    const no = col(r, '納品番号').trim();
    if (!no || /キャンセル|取消/.test(col(r, '対応状況'))) continue;
    if (!byNo.has(no))
      byNo.set(no, { deliveryNo: no, date: pad(col(r, '納品日')), customer: col(r, '取引先名').trim(), customerCode: col(r, '取引先コード').trim(), lines: [] });
    const d = byNo.get(no);
    const rawName = col(r, '商品名');
    const unit = (col(r, '納品単位') || col(r, '単位')).trim();
    d.lines.push({
      id: `D-${no}-${d.lines.length + 1}`, deliveryNo: no, lineNo: d.lines.length + 1, date: d.date, customer: d.customer,
      code: col(r, '商品コード').trim(), rawName, name: cleanName(rawName), key: nameKey(rawName),
      spec: col(r, '規格').trim(), specMl: specToMl(col(r, '規格')),
      qty: num(col(r, '納品数')), unit: /^cs$/i.test(unit) ? 'ケース' : unit, unitPrice: num(col(r, '単価')),
      taxRate: num(String(col(r, '税率')).replace('%', '')) || null, amount: num(col(r, '金額(税抜)')),
    });
  }
  return [...byNo.values()].sort((a, b) => a.date.localeCompare(b.date) || a.deliveryNo.localeCompare(b.deliveryNo));
}

const custKey = (s) => String(s || '').normalize('NFKC').replace(/\s/g, '');
const matchKey = (l, customer) => [custKey(customer), l.date, l.code || '', l.key, Number(l.qty) || 0, Number(l.amount) || 0].join('\u0000');

// 納品書の明細を、請求の明細と1行ずつ突き合わせる（同じ内容が複数あれば数も合わせる。月はまたいで探す）。
// 戻り値
//   provisional：まだ請求されていない月の、請求にない納品（＝速報として売上に足す）
//   onlyDelivery：請求が済んだ月なのに、請求にない納品（抜けの確認用。売上には足さない）
//   onlyInvoice：納品書を取り込んだ期間なのに、納品書にない請求
export function matchDeliveries(deliveryLines, invoiceLines, invoices, today) {
  const pool = new Map();
  const tanomu = invoiceLines.filter((l) => invoices[l.invoiceNo] && invoices[l.invoiceNo].source !== 'infomart');
  for (const l of tanomu) {
    const k = matchKey(l, invoices[l.invoiceNo].customer);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(l);
  }
  const rest = [];
  let matched = 0;
  for (const d of deliveryLines) {
    if (pool.get(matchKey(d, d.customer))?.shift()) matched++;
    else rest.push(d);
  }

  // 月の請求が済んだか：月が終わっていて、その月に納品した取引先の半分以上に請求がある
  const custs = (lines, nameOf) => {
    const m = new Map();
    for (const l of lines) {
      const k = l.date.slice(0, 7);
      if (!m.has(k)) m.set(k, new Set());
      m.get(k).add(custKey(nameOf(l)));
    }
    return m;
  };
  const delivered = custs(deliveryLines, (l) => l.customer);
  const billed = custs(tanomu, (l) => invoices[l.invoiceNo].customer);
  const closed = (month) => {
    if (month >= today.slice(0, 7)) return false;
    const d = [...(delivered.get(month) || [])];
    return d.filter((c) => billed.get(month)?.has(c)).length * 2 >= d.length;
  };
  // 納品書を取り込んだ期間（月ごとの最初〜最後の納品日）
  const range = new Map();
  for (const l of deliveryLines) {
    const r = range.get(l.date.slice(0, 7));
    if (!r) range.set(l.date.slice(0, 7), [l.date, l.date]);
    else {
      if (l.date < r[0]) r[0] = l.date;
      if (l.date > r[1]) r[1] = l.date;
    }
  }
  const inRange = (l) => {
    const r = range.get(l.date.slice(0, 7));
    return r && l.date >= r[0] && l.date <= r[1];
  };
  return {
    matched,
    provisional: rest.filter((l) => !closed(l.date.slice(0, 7))),
    onlyDelivery: rest.filter((l) => closed(l.date.slice(0, 7))),
    onlyInvoice: [...pool.values()].flat().filter(inRange),
  };
}
