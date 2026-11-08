// 月別集計（年度は4月〜翌3月）
import { CATEGORY_ORDER, categoryFor, bottlesOf, isExcluded } from './master.js';
import { findProduct } from './cloud-store.js';

export const UNCLASSIFIED = '未登録の商品';

export function fiscalYearOf(dateStr) {
  const [y, m] = dateStr.split('/').map(Number);
  return m >= 4 ? y : y - 1;
}

export function monthsOfFiscalYear(fy) {
  const out = [];
  for (let i = 0; i < 12; i++) {
    const m = ((3 + i) % 12) + 1;
    const y = m >= 4 ? fy : fy + 1;
    out.push(`${y}/${String(m).padStart(2, '0')}`);
  }
  return out;
}

export function fiscalYears(lines) {
  const set = new Set(lines.map((l) => fiscalYearOf(l.date)));
  return [...set].sort((a, b) => b - a);
}

// 売上：明細の金額は税抜。tax='incl' のときは明細ごとの税率（不明なら10%）で税込にする
export function salesOf(l, tax = 'excl') {
  const a = Number(l.amount) || 0;
  return tax === 'incl' ? a * (1 + (Number(l.taxRate) || 10) / 100) : a;
}

// 明細1行を集計上どう扱うか（集計表と内訳で同じ判定を使う）
// 戻り値 null = 集計対象外（送料など）
export function classifyLine(l, mode = 'category', tax = 'excl') {
  const p = findProduct(l);
  if (isExcluded(l, p)) return null;
  const rowName = !p ? UNCLASSIFIED : mode === 'kind' ? p.kind : categoryFor(p.kind, p.volumeMl);
  const bottles = bottlesOf(l, p);
  const ml = p?.volumeMl ?? l.specMl ?? 0; // 未登録でもCSVの規格があればリットルを出す
  return { product: p, rowName, bottles, liters: (bottles * ml) / 1000, sales: salesOf(l, tax) };
}

// 内訳：条件（年度・行・月）に当てはまる明細を、商品ごとにまとめる
export function breakdown(lines, fy, mode, { row = null, month = null } = {}, tax = 'excl') {
  const groups = new Map();
  const total = { bottles: 0, liters: 0, sales: 0 };
  for (const l of lines) {
    if (fiscalYearOf(l.date) !== fy) continue;
    if (month && l.date.slice(0, 7) !== month) continue;
    const c = classifyLine(l, mode, tax);
    if (!c || (row && c.rowName !== row)) continue;
    const gk = c.product ? `p:${c.product.id}` : `k:${l.key}`;
    if (!groups.has(gk)) {
      groups.set(gk, {
        key: gk,
        product: c.product,
        name: c.product?.name || l.name,
        rowName: c.rowName,
        sampleLine: l,
        items: [],
        bottles: 0,
        liters: 0,
        sales: 0,
      });
    }
    const g = groups.get(gk);
    g.items.push({ line: l, ...c });
    for (const t of [g, total]) {
      t.bottles += c.bottles;
      t.liters += c.liters;
      t.sales += c.sales;
    }
  }
  const list = [...groups.values()].sort((a, b) => b.bottles - a.bottles || a.name.localeCompare(b.name, 'ja'));
  for (const g of list) g.items.sort((a, b) => a.line.date.localeCompare(b.line.date));
  return { groups: list, total };
}

// mode: 'category'（報告表の容量区分） | 'kind'（酒類の品目）
export function aggregate(lines, fy, mode = 'category', tax = 'excl') {
  const months = monthsOfFiscalYear(fy);
  const rows = new Map();
  const ensure = (name) => {
    if (!rows.has(name)) {
      rows.set(name, {
        name,
        months: Object.fromEntries(months.map((m) => [m, { bottles: 0, liters: 0, sales: 0 }])),
        total: { bottles: 0, liters: 0, sales: 0 },
      });
    }
    return rows.get(name);
  };
  if (mode === 'category') CATEGORY_ORDER.forEach(ensure);

  const total = { bottles: 0, liters: 0, sales: 0 };
  const monthTotals = Object.fromEntries(months.map((m) => [m, { bottles: 0, liters: 0, sales: 0 }]));

  for (const l of lines) {
    if (fiscalYearOf(l.date) !== fy) continue;
    const month = l.date.slice(0, 7);
    const c = classifyLine(l, mode, tax);
    if (!c) continue; // 送料・クール便など
    const { rowName, bottles, liters, sales } = c;
    const add = (t) => {
      t.bottles += bottles;
      t.liters += liters;
      t.sales += sales;
    };
    const row = ensure(rowName);
    add(row.months[month]);
    add(row.total);
    add(monthTotals[month]);
    add(total);
  }

  // 未登録は最後に
  const list = [...rows.values()].sort((a, b) => {
    if (a.name === UNCLASSIFIED) return 1;
    if (b.name === UNCLASSIFIED) return -1;
    return 0;
  });
  return { months, rows: list, monthTotals, total };
}
