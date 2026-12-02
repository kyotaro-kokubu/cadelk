// 月別集計（年度は4月〜翌3月）
import { CATEGORY_ORDER, GROUPS, LIQUOR_KINDS, categoryFor, bottlesOf, groupOfLine, isExcluded, kindOf } from './master.js';
import { findProduct } from './cloud-store.js';

export const UNCLASSIFIED = '未登録の商品';
export const NONALC_ROW = 'ノンアル飲料';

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

// 明細をどの日付の月に入れるか。basis: 'trade'（取引日） | 'invoice'（請求日）
export function dateOf(l, basis = 'trade', invoices = {}) {
  if (basis === 'invoice') return invoices[l.invoiceNo]?.invoiceDate || l.date;
  return l.date;
}

export function fiscalYears(lines, basis = 'trade', invoices = {}) {
  const set = new Set(lines.map((l) => fiscalYearOf(dateOf(l, basis, invoices))));
  return [...set].sort((a, b) => b - a);
}

// 売上：明細の金額は税抜。tax='incl' のときは明細ごとの税率（不明なら10%）で税込にする
export function salesOf(l, tax = 'excl') {
  const a = Number(l.amount) || 0;
  return tax === 'incl' ? a * (1 + (Number(l.taxRate) || 10) / 100) : a;
}

// 明細1行を集計上どう扱うか（集計表と内訳で同じ判定を使う）
// mode: 'category'（坂田さんの表の容量区分） | 'kind'（酒類の品目） | 'group'（商品の種類・売上用）
// 戻り値 null = この表には入れない明細（容量区分・品目の表での食品・送料など）
export function classifyLine(l, mode = 'category', tax = 'excl') {
  const p = findProduct(l);
  if (mode !== 'group' && isExcluded(l, p)) return null;
  let rowName;
  if (mode === 'group') rowName = groupOfLine(l, p) || UNCLASSIFIED;
  else if (!p) rowName = UNCLASSIFIED;
  else if (mode === 'kind') rowName = kindOf(p) || NONALC_ROW;
  else rowName = categoryFor(p);
  const bottles = bottlesOf(l, p);
  const ml = p?.volumeMl ?? l.specMl ?? 0; // 未登録でもCSVの規格があればリットルを出す
  return { product: p, rowName, bottles, liters: (bottles * ml) / 1000, sales: salesOf(l, tax) };
}

// opts: { mode, tax, basis, invoices }
const optsOf = (o = {}) => ({ mode: 'category', tax: 'excl', basis: 'trade', invoices: {}, ...o });

// 内訳：条件（年度・行・月）に当てはまる明細を、商品ごとにまとめる
export function breakdown(lines, fy, { row = null, month = null } = {}, o) {
  const { mode, tax, basis, invoices } = optsOf(o);
  const groups = new Map();
  const total = { bottles: 0, liters: 0, sales: 0 };
  for (const l of lines) {
    const d = dateOf(l, basis, invoices);
    if (fiscalYearOf(d) !== fy) continue;
    if (month && d.slice(0, 7) !== month) continue;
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
  const key = mode === 'group' ? 'sales' : 'bottles';
  const list = [...groups.values()].sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name, 'ja'));
  for (const g of list) g.items.sort((a, b) => a.line.date.localeCompare(b.line.date));
  return { groups: list, total };
}

export function aggregate(lines, fy, o) {
  const { mode, tax, basis, invoices } = optsOf(o);
  const months = monthsOfFiscalYear(fy);
  const rows = new Map();
  const ensure = (name) => {
    if (!rows.has(name)) {
      rows.set(name, {
        name,
        months: Object.fromEntries(months.map((m) => [m, { bottles: 0, liters: 0, sales: 0, count: 0 }])),
        total: { bottles: 0, liters: 0, sales: 0, count: 0 },
      });
    }
    return rows.get(name);
  };
  const order = mode === 'category' ? CATEGORY_ORDER : mode === 'group' ? GROUPS : LIQUOR_KINDS;
  if (mode !== 'kind') order.forEach(ensure);

  const total = { bottles: 0, liters: 0, sales: 0, count: 0 };
  const monthTotals = Object.fromEntries(months.map((m) => [m, { bottles: 0, liters: 0, sales: 0, count: 0 }]));

  for (const l of lines) {
    const d = dateOf(l, basis, invoices);
    if (fiscalYearOf(d) !== fy) continue;
    const month = d.slice(0, 7);
    const c = classifyLine(l, mode, tax);
    if (!c) continue;
    const add = (t) => {
      t.bottles += c.bottles;
      t.liters += c.liters;
      t.sales += c.sales;
      t.count++;
    };
    const row = ensure(c.rowName);
    add(row.months[month]);
    add(row.total);
    add(monthTotals[month]);
    add(total);
  }

  // 品目の表は報告書の順。未登録は最後に
  const rank = (n) => (n === UNCLASSIFIED ? 1e3 : mode === 'kind' && n === NONALC_ROW ? 999 : order.indexOf(n) < 0 ? 500 : order.indexOf(n));
  const list = [...rows.values()].sort((a, b) => (mode === 'category' ? (a.name === UNCLASSIFIED) - (b.name === UNCLASSIFIED) : rank(a.name) - rank(b.name)));
  return { months, rows: list, monthTotals, total };
}

// 税務署に出す「酒類の販売数量等報告書」の形：品目ごとのリットル（年度合計、取引日で集計）
// customerTypes: { 取引先ID: '対卸売業者' | '対小売業者' | '小売' }（未設定は小売）
export const REPORT_COLUMNS = ['対卸売業者', '対小売業者', '小売'];
export const customerIdOf = (inv) =>
  inv?.customerCode ? `c_${inv.customerCode}` : `n_${String(inv?.customer || '').replace(/\//g, '／').slice(0, 200)}`;

export function officialReport(lines, fy, invoices, customerTypes = {}) {
  const rows = Object.fromEntries(LIQUOR_KINDS.map((k) => [k, Object.fromEntries(REPORT_COLUMNS.map((c) => [c, 0]))]));
  const pending = { unregistered: 0, unregisteredLiters: 0 };
  for (const l of lines) {
    if (fiscalYearOf(l.date) !== fy) continue;
    const p = findProduct(l);
    const g = groupOfLine(l, p);
    if (g === null) {
      pending.unregistered++;
      pending.unregisteredLiters += (bottlesOf(l, null) * (l.specMl || 0)) / 1000;
      continue;
    }
    if (g !== '酒類') continue;
    const col = customerTypes[customerIdOf(invoices[l.invoiceNo])] || '小売';
    rows[kindOf(p)][col] += (bottlesOf(l, p) * (Number(p.volumeMl) || 0)) / 1000;
  }
  // リットル位で四捨五入（記載要領7）。合計は四捨五入した各行の計
  const r = (n) => Math.round(n);
  const list = LIQUOR_KINDS.map((k) => ({ name: k, raw: rows[k], values: Object.fromEntries(REPORT_COLUMNS.map((c) => [c, r(rows[k][c])])) }));
  const total = Object.fromEntries(REPORT_COLUMNS.map((c) => [c, list.reduce((s, x) => s + x.values[c], 0)]));
  return { rows: list, total, pending };
}
