// タノム管理画面の「商品CSV」から商品マスタを更新する
// 取り込む項目：商品名・商品コード・規格（容量）・入数・注文単位・税区分・単価（参考値）
// 在庫数は商品マスタとは別に、取り込んだ日の在庫として残す（stockOf）。上代・バーコード・商品説明は取り込まない。
import { parseCsv, specToMl } from './csv-parser.js';
import { nameKey, cleanName, looseKey } from './normalize.js';
import { guessProduct } from './master.js';
import { OTHER_STYLE, countryOf, makesOf, styleFromCategories } from './style.js';

const REQUIRED = ['商品名', '規格', '単価', '単価単位'];
// タノムのカテゴリ番号（管理画面の大分類）
const CAT_NONALC = '009'; // ノンアル
const CAT_LIQUEUR = '010'; // リキュール・その他
const STANDARD_ML = [750, 1500, 3000, 375, 5000];

export function isTanomuProductCsv(text) {
  const head = text.slice(0, 400);
  return REQUIRED.every((h) => head.includes(h)) && !head.includes('請求番号');
}

const num = (s) => {
  const n = Number(String(s ?? '').replace(/[¥,\s]/g, ''));
  return Number.isFinite(n) && String(s ?? '').trim() !== '' ? n : null;
};
const unitOf = (u) => (/^cs$/i.test(String(u).trim()) ? 'ケース' : String(u || '').trim());

export function parseTanomuProductCsv(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const header = rows[0].map((h) => h.trim());
  const missing = REQUIRED.filter((h) => !header.includes(h));
  if (missing.length) throw new Error(`タノムの商品CSVではありません（${missing.join('・')} の列がありません）`);
  const col = (r, name) => r[header.indexOf(name)] ?? '';
  const seen = new Set();
  const items = [];
  for (const r of rows.slice(1)) {
    const rawName = col(r, '商品名');
    if (!rawName.trim()) continue;
    const key = nameKey(rawName);
    if (seen.has(key)) continue; // 同名の重複は先頭を採用
    seen.add(key);
    const cats = col(r, 'カテゴリ')
      .split(/[,、]/)
      .map((s) => s.trim())
      .filter(Boolean);
    items.push({
      rawName,
      key,
      code: col(r, '商品コード').trim(),
      spec: col(r, '規格').trim(),
      specMl: specToMl(col(r, '規格')),
      caseSize: num(col(r, '入数')),
      orderUnit: unitOf(col(r, '注文単位')),
      priceUnit: unitOf(col(r, '単価単位')),
      unitPrice: num(col(r, '単価')),
      taxRate: num(String(col(r, '税区分')).replace('%', '')),
      cats,
      stock: num(col(r, '在庫数')),
      sale: col(r, '商品種別').trim() === '特価品' ? '特価品' : '',
    });
  }
  return items;
}

// 分析用の在庫（在庫数が空欄の商品は、数を管理していないので入れない）
export const stockOf = (items) =>
  items.filter((x) => x.stock !== null).map((x) => ({ key: x.key, code: x.code, name: cleanName(x.rawName), unit: x.orderUnit, price: x.unitPrice || 0, qty: x.stock, sale: x.sale }));

// CSVの1商品から、種類・品目・容量の推測と「要確認」の判定をする
function guessFor(item) {
  const g = guessProduct(item.rawName, item.specMl, item.taxRate);
  let { kind, group } = g;
  if (item.cats.includes(CAT_NONALC) && group === '酒類') {
    group = 'ノンアル飲料';
    kind = null;
  }
  const volumeMl = item.specMl || g.volumeMl;
  const needsReview =
    group !== '酒類' ||
    kind !== '果実酒' ||
    item.cats.includes(CAT_LIQUEUR) ||
    item.cats.includes(CAT_NONALC) ||
    !item.specMl ||
    !STANDARD_ML.includes(volumeMl);
  return { kind, group, volumeMl, needsReview };
}

// 分析用のタイプ・造り・国（カテゴリと商品名の絵文字から）
// 「リキュール・その他」だけの果実酒（甘口など）は、ワインのタイプに入れない
const styleFields = (item, kind) => ({ style: styleFromCategories(item.cats) || (kind === '果実酒' && item.cats.includes(CAT_LIQUEUR) ? OTHER_STYLE : null), makes: makesOf(item.rawName), country: countryOf(item.rawName) });

const priceFields = (item) => ({
  unitPrice: item.unitPrice,
  priceUnit: item.priceUnit || null,
  orderUnit: item.orderUnit || null,
  taxRate: item.taxRate,
});

// 既存マスタとの突き合わせ（反映前のプレビュー用）
export function planMasterUpdate(items, products) {
  const byCode = new Map();
  const byKey = new Map();
  // 日付・ヴィンテージ違いを無視したキー。別の商品が同じキーになる場合は使わない
  const byLoose = new Map();
  for (const p of products) {
    if (p.code && !byCode.has(p.code)) byCode.set(p.code, p);
    for (const k of p.keys || []) {
      if (!byKey.has(k)) byKey.set(k, p);
      const lk = looseKey(k);
      if (lk.length < 4) continue;
      const prev = byLoose.get(lk);
      if (prev === undefined) byLoose.set(lk, p);
      else if (prev && prev.id !== p.id) byLoose.set(lk, null);
    }
  }
  const plan = {
    updates: [], creates: [], unchanged: 0, priceChanged: 0, volumeConflicts: [], reviewNew: 0, autoFixed: 0,
    renamed: [], caseKept: [], styled: 0,
  };
  const touched = new Set();

  for (const it of items) {
    let p = byKey.get(it.key) || (it.code && byCode.get(it.code)) || null;
    if (!p) {
      // タノム側で商品名が変わった（日付表記の追加・削除など）商品は、既存の商品に名前を追加する
      p = byLoose.get(looseKey(it.key)) || null;
      if (p && !touched.has(p.id)) plan.renamed.push({ name: p.name, csvName: cleanName(it.rawName) });
    }
    if (p && touched.has(p.id)) continue;
    if (!p) {
      const g = guessFor(it);
      if (g.needsReview) plan.reviewNew++;
      plan.creates.push({
        name: cleanName(it.rawName),
        code: it.code,
        volumeMl: g.volumeMl,
        caseSize: it.caseSize,
        kind: g.kind,
        group: g.group,
        keys: [it.key],
        source: 'tanomu-csv',
        needsReview: g.needsReview,
        ...priceFields(it),
        ...styleFields(it, g.kind),
      });
      continue;
    }
    touched.add(p.id);
    const ch = {};
    if (it.code && p.code !== it.code) ch.code = it.code;
    if (it.caseSize && p.caseSize !== it.caseSize) {
      // 手で直した入数はタノムの値で上書きしない
      if (p.manualEdit && p.caseSize) plan.caseKept.push({ name: p.name, master: p.caseSize, csv: it.caseSize });
      else ch.caseSize = it.caseSize;
    }
    for (const [k, v] of Object.entries(priceFields(it))) if ((p[k] ?? null) !== (v ?? null)) ch[k] = v;
    const st = styleFields(it, p.kind);
    // 手で選んだタイプは上書きしない
    if (st.style && st.style !== p.style && !p.styleManual && !(p.style && st.style === OTHER_STYLE)) {
      ch.style = st.style;
      plan.styled++;
    }
    if (st.makes.length && String(st.makes) !== String(p.makes || [])) ch.makes = st.makes;
    if (st.country && st.country !== p.country) ch.country = st.country;
    if ('unitPrice' in ch && p.unitPrice != null) plan.priceChanged++;
    if (!(p.keys || []).includes(it.key)) ch.keys = [...(p.keys || []), it.key];

    if (p.source === 'auto' && p.needsReview && !p.manualEdit) {
      // 請求CSVから仮登録した商品は、商品CSVの規格・カテゴリで判定し直す
      const g = guessFor(it);
      if (p.volumeMl !== g.volumeMl) ch.volumeMl = g.volumeMl;
      if (p.kind !== g.kind) ch.kind = g.kind;
      if (p.group !== g.group) ch.group = g.group;
      if (p.needsReview !== g.needsReview) ch.needsReview = g.needsReview;
      if (!g.needsReview) plan.autoFixed++;
    } else if (it.specMl && p.volumeMl !== it.specMl && !p.manualEdit) {
      // 容量が食い違う場合は書き換えずに「要確認」を付ける
      plan.volumeConflicts.push({ name: p.name, master: p.volumeMl, csv: it.specMl });
      if (!p.needsReview) ch.needsReview = true;
    }
    if (Object.keys(ch).length) plan.updates.push({ id: p.id, changes: ch });
    else plan.unchanged++;
  }
  return plan;
}
