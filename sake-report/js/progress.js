// 「今月」の数字：売上と仕入の累計と、前月・前年の同じ時点
export const addMonths = (ym, k) => {
  const [y, m] = ym.split('/').map(Number);
  const t = y * 12 + m - 1 + k;
  return `${Math.floor(t / 12)}/${String((t % 12) + 1).padStart(2, '0')}`;
};
export const daysIn = (ym) => new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0).getDate();

// 日ごとの累計（1日〜月末）
export function cumulative(items, ym) {
  const out = Array(daysIn(ym)).fill(0);
  for (const x of items) if (x.date.slice(0, 7) === ym) out[Number(x.date.slice(8)) - 1] += Number(x.amount) || 0;
  for (let i = 1; i < out.length; i++) out[i] += out[i - 1];
  return out;
}
const upTo = (cum, day) => cum[Math.min(day, cum.length) - 1] ?? 0;

// sales: [{ date, amount, source }]（source は 'infomart' か 'tanomu'）, purchases: [{ date, amount, use }]
export function monthProgress(sales, purchases, ym, today) {
  const current = ym === today.slice(0, 7);
  const past = sales.filter((s) => s.date <= today);
  const mine = past.filter((s) => s.date.slice(0, 7) === ym);
  const last = (list) => list.reduce((m, s) => (s.date > m ? s.date : m), '');
  const salesThrough = last(mine);
  // 売上は、取り込んである最後の日までで比べる（まだ取り込んでいない日を「売れていない」と見せないため）
  const day = !current ? daysIn(ym) : salesThrough ? Number(salesThrough.slice(8)) : 0;
  // 月の途中はインフォマートの売上が入らないので、比べる相手もタノムだけにそろえる
  const tanomuOnly = current && !mine.some((s) => s.source === 'infomart');
  const base = tanomuOnly ? past.filter((s) => s.source !== 'infomart') : past;
  const has = (list, m) => list.some((s) => s.date.slice(0, 7) === m);
  const at = (list, m, d) => (d && has(list, m) ? upTo(cumulative(list, m), m !== ym && d >= daysIn(ym) ? 31 : d) : null);
  const prev = addMonths(ym, -1);
  const lastYear = addMonths(ym, -12);
  const buyDay = current ? Number(today.slice(8)) : daysIn(ym);
  const bought = purchases.filter((p) => p.date.slice(0, 7) === ym && p.date <= today);
  const byUse = { 在庫用: 0, 取り寄せ: 0, 直送: 0 };
  for (const p of bought) byUse[p.use] += p.amount;
  return {
    ym, current, day, tanomuOnly,
    sales: mine.reduce((s, x) => s + x.amount, 0),
    salesPrev: at(base, prev, day),
    salesLastYear: at(base, lastYear, day),
    purchases: bought.reduce((s, x) => s + x.amount, 0),
    byUse,
    hasPurchases: bought.length > 0,
    buyDay,
    purchasesPrev: at(purchases, prev, buyDay),
    weeks: weeksOf(mine, sales, bought, ym, prev, current, last(mine.filter((s) => s.source !== 'infomart')), today),
    curves: {
      sales: cumulative(mine, ym).slice(0, day),
      purchases: cumulative(bought, ym).slice(0, buyDay),
      prev: has(base, prev) ? cumulative(base, prev) : [],
    },
  };
}

// 1〜7日、8〜14日…と7日ごと（どの週も同じ曜日が1回ずつ入る）。タノムの売上・前月の同じ週・仕入
// インフォマートは請求後にまとめて入るので、週に分けずに1行にする
const WEEKS = [[1, 7], [8, 14], [15, 21], [22, 28], [29, 31]];
function weeksOf(mine, sales, bought, ym, prev, current, through, today) {
  const sum = (list, m, [a, b]) => list.filter((x) => x.date.slice(0, 7) === m && Number(x.date.slice(8)) >= a && Number(x.date.slice(8)) <= b).reduce((s, x) => s + x.amount, 0);
  const tanomu = (list) => list.filter((s) => s.source !== 'infomart');
  const infomart = (list) => list.filter((s) => s.source === 'infomart');
  const hasPrev = sales.some((s) => s.date.slice(0, 7) === prev);
  const thru = current ? Number(through.slice(8)) || 0 : 31;
  const now = current ? Number(today.slice(8)) : 31;
  const rows = WEEKS.filter(([a]) => a <= daysIn(ym)).map(([a, z]) => {
    const b = Math.min(z, daysIn(ym));
    return {
      from: a, to: b,
      // 未取込：始まっているのに納品書がまだない週。until：途中まで取り込んである週
      state: thru >= a ? 'in' : now >= a ? 'none' : 'future',
      until: thru >= a && thru < b ? thru : null,
      sales: sum(tanomu(mine), ym, [a, b]),
      prev: hasPrev && a <= daysIn(prev) ? sum(tanomu(sales), prev, [a, z]) : null,
      purchases: now >= a ? sum(bought, ym, [a, b]) : null,
    };
  });
  const all = [1, 31];
  return {
    rows,
    infomart: { sales: sum(infomart(mine), ym, all), prev: hasPrev ? sum(infomart(sales), prev, all) : null },
    total: { sales: sum(mine, ym, all), prev: hasPrev ? sum(sales, prev, all) : null, purchases: sum(bought, ym, all) },
  };
}
