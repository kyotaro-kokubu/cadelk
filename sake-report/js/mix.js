// 分析：タイプ別（打ち分け）の本数・売上と、取引先別・商品別の上位
import { bottlesOf, groupOfLine } from './master.js';
import { ALL_TYPES, NO_TYPE, NOT_WINE, typeOfStyle } from './style.js';

const WINE_KINDS = ['果実酒', '甘味果実酒'];
export function typeOfLine(line, p) {
  const g = groupOfLine(line, p);
  if (g === null) return NO_TYPE; // 未登録の商品
  if (g !== '酒類') return NOT_WINE;
  return typeOfStyle(p.style) || (WINE_KINDS.includes(p.kind) || !p.kind ? NO_TYPE : NOT_WINE);
}

// period: 'fiscal'（4〜3月） | 'calendar'（1〜12月）
export const yearOf = (date, period) => Number(date.slice(0, 4)) - (period === 'fiscal' && Number(date.slice(5, 7)) < 4 ? 1 : 0);
export const monthsOf = (year, period) =>
  Array.from({ length: 12 }, (_, i) => {
    const m = period === 'fiscal' ? ((i + 3) % 12) + 1 : i + 1;
    return `${period === 'fiscal' && m < 4 ? year + 1 : year}/${String(m).padStart(2, '0')}`;
  });

const zero = () => ({ sales: 0, bottles: 0, types: Object.fromEntries(ALL_TYPES.map((t) => [t, { sales: 0, bottles: 0 }])) });

// 月ごとの集計（データのない月はキーがない）
export function monthlyMix(lines, findProduct) {
  const months = new Map();
  for (const l of lines) {
    const p = findProduct(l);
    const type = typeOfLine(l, p);
    const ym = l.date.slice(0, 7);
    if (!months.has(ym)) months.set(ym, zero());
    const m = months.get(ym);
    const g = groupOfLine(l, p);
    const bottles = g === null || g === '酒類' || g === 'ノンアル飲料' ? bottlesOf(l, p) : 0;
    const sales = Number(l.amount) || 0;
    for (const t of [m, m.types[type]]) {
      t.sales += sales;
      t.bottles += bottles;
    }
  }
  return months;
}
export function sumMonths(months, keys) {
  const out = zero();
  for (const k of keys) {
    const m = months.get(k);
    if (!m) continue;
    out.sales += m.sales;
    out.bottles += m.bottles;
    for (const t of ALL_TYPES) {
      out.types[t].sales += m.types[t].sales;
      out.types[t].bottles += m.types[t].bottles;
    }
  }
  return out;
}

export function ranking(lines, findProduct, customerOf) {
  const customers = new Map();
  const products = new Map();
  for (const l of lines) {
    const p = findProduct(l);
    const c = customerOf(l) || '（名前なし）';
    customers.set(c, (customers.get(c) || 0) + (Number(l.amount) || 0));
    const g = groupOfLine(l, p);
    if (g !== null && g !== '酒類' && g !== 'ノンアル飲料') continue;
    const k = p ? p.id : l.key;
    const e = products.get(k) || { name: p?.name || l.name, type: typeOfLine(l, p), bottles: 0, sales: 0 };
    e.bottles += bottlesOf(l, p);
    e.sales += Number(l.amount) || 0;
    products.set(k, e);
  }
  return {
    customers: [...customers].map(([name, sales]) => ({ name, sales })).sort((a, b) => b.sales - a.sales),
    products: [...products.values()].sort((a, b) => b.bottles - a.bottles),
  };
}
