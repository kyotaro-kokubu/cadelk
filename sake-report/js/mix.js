// 分析：タイプ別（打ち分け）の本数・売上と、取引先別・商品別の上位
import { bottlesOf, groupOfLine } from './master.js';
import { ALL_TYPES, NO_TYPE, NOT_WINE, TYPES, guessStyle, typeOfStyle } from './style.js';

export function typeOfLine(line, p) {
  const g = groupOfLine(line, p);
  if (g === null) return NO_TYPE; // 未登録の商品
  if (g !== '酒類') return NOT_WINE;
  // シェリー・ベルモット・マルサラなどの甘味果実酒は、タイプを選んだときだけワインに入れる
  return typeOfStyle(p.style) || (p.kind && p.kind !== '果実酒' ? NOT_WINE : typeOfStyle(guessStyle(p.name)) || NO_TYPE);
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
    products: [...products.entries()].map(([id, e]) => ({ id, ...e })).sort((a, b) => b.sales - a.sales),
  };
}

// 在庫と売上のつり合い。stock: タノムの商品CSVの在庫 [{ key, code, name, unit, price, qty, sale }]
// sold: 売れた明細（請求＋まだ請求されていない納品）, keys: 比べる月, since: この日より前にしか売れていなければ「動いていない」
export function stockBalance(stock, sold, findProduct, keys, since) {
  const months = new Set(keys);
  const zeros = () => Object.fromEntries([...TYPES, NO_TYPE].map((t) => [t, { sales: 0, bottles: 0, stock: 0, value: 0 }]));
  const types = zeros();
  const last = new Map();
  const idOf = (l, p) => (p ? p.id : l.key);
  for (const l of sold) {
    const p = findProduct(l);
    const id = idOf(l, p);
    if (Number(l.qty) > 0 && l.date > (last.get(id) || '')) last.set(id, l.date);
    const t = types[typeOfLine(l, p)];
    if (!t || !months.has(l.date.slice(0, 7))) continue;
    t.sales += Number(l.amount) || 0;
    t.bottles += bottlesOf(l, p);
  }
  // 同じ商品が名前違いで2行あれば、1つにまとめる
  const items = new Map();
  for (const s of stock) {
    if (!(s.qty > 0)) continue;
    const p = findProduct(s);
    const type = typeOfLine({ ...s, amount: s.price * s.qty }, p);
    if (!types[type]) continue;
    const bottles = bottlesOf(s, p);
    const value = s.qty * s.price;
    types[type].stock += bottles;
    types[type].value += value;
    const id = idOf(s, p);
    const e = items.get(id) || { id, name: p?.name || s.name, type, bottles: 0, value: 0, sale: '', last: last.get(id) || '' };
    e.bottles += bottles;
    e.value += value;
    e.sale ||= s.sale || '';
    items.set(id, e);
  }
  const all = Object.values(types).reduce((a, t) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] + t[k]])), { sales: 0, bottles: 0, stock: 0, value: 0 });
  const list = [...items.values()];
  return { types, all, items: list, idle: list.filter((x) => x.last < since).sort((a, b) => b.value - a.value) };
}
