// インフォマートの請求明細CSV（商品単位）と商品マスタCSV
// 請求番号ごとに1件の請求書にする（ホテル本体とレストランは「取引先名」として明細に残す）
import { parseCsv, specToMl } from './csv-parser.js';
import { cleanName, nameKey, looseKey } from './normalize.js';
import { guessProduct } from './master.js';
import { INFOMART_STYLE } from './style.js';

const num = (s) => {
  const t = String(s ?? '').replace(/[¥,\s]/g, '');
  return t === '' || t === '-' ? null : Number(t);
};
const pad = (d) => String(d || '').trim().replace(/-/g, '/').replace(/\/(\d)(?=\/|$)/g, '/0$1');
const unwrap = (h) => h.trim().replace(/^[[［]|[\]］]$/g, '');

const REQUIRED = ['請求No', '承認日', '取引先名', '伝票日付', '伝票No', '税抜金額', '商品名', '数量', '商品金額', '消費税率'];
export const isInfomartCsv = (text) => ['[請求No]', '[伝票日付]', '[税抜金額]', '[商品金額]'].every((h) => text.slice(0, 1500).includes(h));

export function parseInfomartCsv(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const hi = rows.findIndex((r) => r.some((v) => unwrap(v) === '請求No'));
  const header = (rows[hi] || []).map(unwrap);
  const missing = REQUIRED.filter((h) => !header.includes(h));
  if (missing.length) throw new Error(`インフォマートの請求明細CSVではありません（${missing.join('・')} の列がありません）`);

  // 列の数が違う行（先頭の対象月・最後の注記）は明細ではない
  const recs = rows.slice(hi + 1).filter((r) => r.length === header.length).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i].trim()])));
  const byNo = Map.groupBy ? Map.groupBy(recs, (r) => r['請求No']) : groupBy(recs, (r) => r['請求No']);
  return [...byNo].filter(([no]) => no).map(([no, rs]) => toInvoice(no, rs)).sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate));
}

function groupBy(list, f) {
  const m = new Map();
  for (const x of list) m.set(f(x), [...(m.get(f(x)) || []), x]);
  return m;
}

function toInvoice(no, recs) {
  const invoiceNo = `IM-${no.replace(/\//g, '-')}`;
  const warnings = [];
  const lines = [];
  const push = (r, o) => {
    const n = lines.length + 1;
    lines.push({
      id: `${invoiceNo}-${n}`, invoiceNo, lineNo: n, date: pad(r['伝票日付']), code: '', slipNo: r['伝票No'], customer: r['取引先名'],
      name: cleanName(o.rawName), key: nameKey(o.rawName), ...o,
    });
    return lines.at(-1);
  };

  for (const slip of groupBy(recs, (r) => `${r['取引先名']}\u0000${r['伝票No']}`).values()) {
    const start = lines.length;
    let reserved = false;
    for (const r of slip) {
      const qty = num(r['数量']) || 0;
      if (!qty) continue; // 数量0の行は飛ばす
      const rate = num(r['消費税率']);
      const gross = num(r['商品金額']) || 0;
      const inclusive = /税込/.test(r['消費税区分'] || '');
      // 税込の単価で登録された行は、消費税（1円未満切り捨て）を引いて税抜にする
      const amount = inclusive && rate ? gross - Math.trunc((gross * rate) / (100 + rate) + 1e-9) : gross;
      const l = push(r, {
        rawName: r['商品名'],
        spec: r['規格・入数/単位'] || '',
        specMl: /\d\s*(ml|l|ℓ|リットル)/i.test((r['規格・入数/単位'] || '').normalize('NFKC')) ? specToMl(r['規格・入数/単位']) : null,
        qty,
        unit: /^(c\/?s|ケース)$/i.test((r['単位'] || '').normalize('NFKC')) ? 'ケース' : r['単位'] || '',
        unitPrice: num(r['単価']) || 0,
        taxRate: rate,
        amount,
      });
      if (/予定|予約/.test(`${r['発送時コメント'] || ''}${r['備考'] || ''}`)) {
        l.reserved = true;
        reserved = true;
      }
    }
    const h = slip[0];
    for (const k of ['送料', 'その他']) {
      const v = num(h[k]);
      if (v) push(h, { rawName: k === '送料' ? '送料' : '調整（その他）', spec: '', specMl: null, qty: 1, unit: '式', unitPrice: v, taxRate: num(h['消費税率']), amount: v });
    }
    // 伝票の「税抜金額」に合わせる。税込単価の端数（1行1円まで）は一番大きい明細で調整する
    const mine = lines.slice(start);
    const net = num(h['税抜金額']);
    const diff = net == null ? 0 : net - mine.reduce((s, l) => s + l.amount, 0);
    if (diff && mine.length && Math.abs(diff) <= mine.length) mine.reduce((a, b) => (b.amount > a.amount ? b : a)).amount += diff;
    else if (diff) warnings.push(`伝票 ${h['伝票No']} の明細の合計が税抜金額と合いません（差 ${diff}円）`);
    if (reserved) warnings.push(`伝票 ${h['伝票No']} は予約販売のようです。伝票日付（${pad(h['伝票日付'])}）の月に数えます`);
  }

  // 「金額」は請求番号の中の取引先ごとの税抜合計。「請求金額」は税の確定前だと「-」
  const heads = [...groupBy(recs, (r) => r['取引先名'] + '\u0000' + r['金額']).values()].map((x) => x[0]);
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const stated = heads.every((h) => num(h['金額']) != null) ? heads.reduce((s, h) => s + num(h['金額']), 0) : null;
  if (stated != null && stated !== subtotal) warnings.push(`明細の合計が請求の金額（税抜）と合いません（差 ${stated - subtotal}円）`);
  const byRate = groupBy(lines, (l) => l.taxRate || 0);
  let total = [...byRate].reduce((t, [rate, ls]) => {
    const sub = ls.reduce((s, l) => s + l.amount, 0);
    return t + sub + Math.floor((sub * rate) / 100);
  }, 0);
  const billed = heads.every((h) => num(h['請求金額']) != null) ? heads.reduce((s, h) => s + num(h['請求金額']), 0) : null;
  if (billed != null) total = billed;
  return {
    invoiceNo, invoiceDate: pad(recs[0]['承認日']), customer: recs[0]['請求先会員名'] || recs[0]['取引先名'], customerCode: '',
    source: 'infomart', lines, subtotal, total, totalFrom: billed != null ? 'csv' : 'calc',
    sumOk: !(stated != null && stated !== subtotal), warnings,
  };
}

// ---- 商品マスタ ----
export const isInfomartProductCsv = (text) => ['食品小分類名', '商品システムコード'].every((h) => text.slice(0, 800).includes(h));

export function parseInfomartProductCsv(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const header = rows[0].map(unwrap);
  const col = (r, n) => (r[header.indexOf(n)] ?? '').trim();
  const seen = new Map();
  for (const r of rows.slice(1)) {
    const rawName = col(r, '商品名');
    const key = nameKey(rawName);
    if (key && !seen.has(key)) seen.set(key, { rawName, key, sub: col(r, '食品小分類名'), spec: col(r, '規格'), caseSize: num(col(r, '入数')) });
  }
  return [...seen.values()];
}

// 既存の商品にはタイプだけを足し、なければ新しく登録する（規格が空なので、容量は要確認）
export function planInfomartProducts(items, products) {
  const byKey = new Map();
  const byLoose = new Map();
  for (const p of products)
    for (const k of p.keys || []) {
      byKey.set(k, byKey.get(k) || p);
      const lk = looseKey(k);
      if (lk.length >= 4) byLoose.set(lk, byLoose.has(lk) && byLoose.get(lk) !== p ? null : p);
    }
  const plan = { updates: [], creates: [], unchanged: 0, reviewNew: 0, priceChanged: 0, autoFixed: 0, renamed: [], caseKept: [], volumeConflicts: [], styled: 0 };
  const created = new Map();
  const touched = new Set();
  for (const it of items) {
    const style = INFOMART_STYLE[it.sub] || null;
    const p = byKey.get(it.key) || byLoose.get(looseKey(it.key));
    if (p) {
      const ch = {};
      if (style && !p.style && !p.styleManual && !touched.has(p.id)) ch.style = style;
      if (Object.keys(ch).length) {
        plan.updates.push({ id: p.id, changes: ch });
        plan.styled++;
        touched.add(p.id);
      } else plan.unchanged++;
      continue;
    }
    // 年違いなど、ほぼ同じ名前は1つの商品にまとめる
    const lk = looseKey(it.key);
    if (lk.length >= 4 && created.has(lk)) {
      created.get(lk).keys.push(it.key);
      continue;
    }
    const specMl = /\d\s*(ml|l|ℓ)/i.test(it.spec.normalize('NFKC')) ? specToMl(it.spec) : null;
    const g = guessProduct(it.rawName, specMl, null);
    let { group, kind } = g;
    if (it.sub === 'ノンアルコール飲料') [group, kind] = ['ノンアル飲料', null];
    else if (it.sub === '送料・運賃') [group, kind] = ['送料・手数料', null];
    else if (it.sub === 'ブランデー') [group, kind] = ['酒類', 'ブランデー'];
    else if (/ワイン/.test(it.sub)) [group, kind] = ['酒類', kind === '甘味果実酒' ? kind : '果実酒'];
    const c = {
      name: cleanName(it.rawName), code: '', volumeMl: g.volumeMl, caseSize: it.caseSize || null, kind, group,
      keys: [it.key], source: 'infomart', needsReview: group !== '送料・手数料' && !(specMl && style), style,
    };
    if (c.needsReview) plan.reviewNew++;
    plan.creates.push(c);
    if (lk.length >= 4) created.set(lk, c);
  }
  return plan;
}
