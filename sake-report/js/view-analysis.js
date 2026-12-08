// 「分析」の上半分：月別／年比較、年度／暦年、打ち分け、取引先・商品の上位（請求が済んだ売上・税抜）
import * as store from './cloud-store.js';
import { $, esc, yen, num, bindTips } from './dom.js';
import { ALL_TYPES, NO_TYPE, NOT_WINE, TYPES, TYPE_COLORS } from './style.js';
import { monthlyMix, monthsOf, ranking, sumMonths, yearOf } from './mix.js';
import { man, niceMax } from './view-month.js';

const ui = { view: 'month', period: 'fiscal', year: null, month: '' };
const root = $('#analysis');
bindTips(root);
root.addEventListener('click', (e) => {
  const b = e.target.closest('[data-an]');
  if (!b) return;
  const [k, v] = b.dataset.an.split(':');
  ui[k] = v;
  ui.month = '';
  if (k === 'period') ui.year = null;
  renderAnalysis();
});
root.addEventListener('change', (e) => {
  if (e.target.id === 'an-year') [ui.year, ui.month] = [Number(e.target.value), ''];
  else if (e.target.id === 'an-month') ui.month = e.target.value;
  else return;
  renderAnalysis();
});

const dot = (t) => `<i class="dot" style="background:${TYPE_COLORS[t]}"></i>`;
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');

export function renderAnalysis() {
  const { lines, invoices, ready } = store.getState();
  if (!ready.invoices || !ready.products) {
    root.innerHTML = '<p class="muted">読み込み中…</p>';
    return;
  }
  const months = monthlyMix(lines, store.findProduct);
  const yName = (y) => (ui.period === 'fiscal' ? `${y}年度` : `${y}年`);
  const years = [...new Set([...months.keys()].map((m) => yearOf(m, ui.period)))].sort((a, b) => b - a);
  if (!years.length) {
    root.innerHTML = '<div class="card"><p class="muted">請求書を取り込むと、ここに売上の構成が出ます。</p></div>';
    return;
  }
  if (!years.includes(ui.year)) ui.year = years[0];
  const all = monthsOf(ui.year, ui.period);
  const withData = all.filter((m) => months.has(m));
  if (ui.month && !withData.includes(ui.month)) ui.month = '';
  const keys = ui.month ? [ui.month] : withData;
  const total = sumMonths(months, keys);
  const before = keys.map((m) => `${Number(m.slice(0, 4)) - 1}${m.slice(4)}`);
  const hasBefore = before.length && before.every((m) => months.has(m));
  const label = ui.month ? `${ui.month.slice(0, 4)}年${Number(ui.month.slice(5))}月` : yName(ui.year);
  const inKeys = new Set(keys);
  const rank = ranking(lines.filter((l) => inKeys.has(l.date.slice(0, 7))), store.findProduct, (l) => invoices[l.invoiceNo]?.customer);
  const wine = [...TYPES, NO_TYPE].reduce((s, t) => s + total.types[t].sales, 0);
  const shown = ALL_TYPES.filter((t) => TYPES.includes(t) || total.types[t].sales || total.types[t].bottles);
  const seg = (k, opts) => `<div class="seg">${opts.map(([v, t]) => `<button data-an="${k}:${v}" class="${ui[k] === v ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  const kpi = (l, v, s) => `<div class="card kpi"><span class="muted">${l}</span><b>${v}</b><span class="muted">${s}</span></div>`;
  const topC = rank.customers.slice(0, 10);

  root.innerHTML = `
    <div class="an-controls">
      ${seg('view', [['month', '月別'], ['year', '年比較']])}
      ${seg('period', [['fiscal', '年度 4〜3月'], ['calendar', '暦年 1〜12月']])}
      <select id="an-year" aria-label="年">${years.map((y) => `<option value="${y}" ${y === ui.year ? 'selected' : ''}>${yName(y)}</option>`).join('')}</select>
      <select id="an-month" aria-label="月"><option value="">全部の月</option>${withData.map((m) => `<option value="${m}" ${m === ui.month ? 'selected' : ''}>${Number(m.slice(5))}月</option>`).join('')}</select>
    </div>
    <div class="kpis">
      ${kpi(`${label}の売上（税抜）`, yen(total.sales), `${keys.length}か月分`)}
      ${kpi('販売本数', `${num(total.bottles)}本`, 'お酒とノンアル飲料')}
      ${kpi('取引先の数', num(rank.customers.length), '請求のあった先')}
      ${kpi('前年の同じ期間', hasBefore ? yen(sumMonths(months, before).sales) : 'データなし', hasBefore ? '同じ月の合計' : '同じ月がそろっていません')}
    </div>
    <div class="two-col">
      <div class="card">
        <div class="card-head"><h2>${ui.view === 'month' ? `${yName(ui.year)} 月別の売上` : '年ごとの構成比（売上）'}</h2></div>
        <p class="legend">${shown.map((t) => `<span>${dot(t)}${t}</span>`).join('')}</p>
        ${ui.view === 'month' ? columns(all.map((m) => ({ label: `${Number(m.slice(5))}月`, mix: months.get(m) }))) : columns([...years].reverse().map((y) => {
          const ks = monthsOf(y, ui.period).filter((m) => months.has(m));
          return { label: `${yName(y)}（${ks.length}か月）`, mix: sumMonths(months, ks) };
        }), true)}
      </div>
      <div class="card">
        <h2>${label}の打ち分け</h2>
        <table class="mix"><thead><tr><th>タイプ</th><th>本数</th><th>売上</th><th>構成比</th></tr></thead><tbody>
          ${shown.map((t) => `<tr><th>${dot(t)}${t}</th><td>${num(total.types[t].bottles)}本</td><td>${yen(total.types[t].sales)}</td><td>${t === NOT_WINE ? '—' : pct(total.types[t].sales, wine)}</td></tr>`).join('')}
        </tbody></table>
        <p class="muted note">構成比はワインの売上の中での割合です。赤微泡は泡に入れています（坂田さんに確認中）。「ワイン以外」はビール・リキュール・ノンアル・食品・送料など。${
          total.types[NO_TYPE].sales ? '「タイプ未設定」は、管理の「商品」でタノムの商品CSVを取り込むか、商品の編集でタイプを選ぶと振り分けられます。' : ''
        }</p>
      </div>
    </div>
    ${ui.view === 'year' ? yearTable(months, all, yName) : ''}
    <div class="two-col">
      <div class="card"><h2>取引先別の売上 上位</h2><ul class="bars">${topC
        .map((c) => `<li><span class="nm">${esc(c.name)}</span><i><b style="width:${Math.max(1, (c.sales / topC[0].sales) * 100)}%"></b></i><span class="v">${yen(c.sales)}</span></li>`)
        .join('')}</ul></div>
      <div class="card"><h2>よく売れた商品 上位（本数）</h2><ul class="simple rank">${rank.products
        .slice(0, 10)
        .map((p) => `<li><div>${dot(p.type)}${esc(p.name)}</div><b>${num(p.bottles)}本</b></li>`)
        .join('')}</ul></div>
    </div>`;
}

// 積み上げの縦棒。ratio=true は年ごとの100%（ワインの中の割合）
function columns(cols, ratio = false) {
  const types = ratio ? [...TYPES, NO_TYPE] : ALL_TYPES;
  const sum = (m) => (m ? types.reduce((s, t) => s + Math.max(0, m.types[t].sales), 0) : 0);
  const max = ratio ? 1 : niceMax(Math.max(1, ...cols.map((c) => sum(c.mix))));
  return `<div class="cols-wrap"><div class="y"><span>${ratio ? '100%' : man(max)}</span><span>${ratio ? '50%' : man(max / 2)}</span><span>0</span></div>
    <div class="cols">${cols
      .map((c) => {
        const s = sum(c.mix);
        const tip = [c.label, s ? (ratio ? '' : `合計 ${yen(s)}`) : 'データなし', ...types.filter((t) => c.mix?.types[t].sales).map((t) => `${t} ${yen(c.mix.types[t].sales)}（${pct(c.mix.types[t].sales, s)}）`)].filter(Boolean).join('\n');
        return `<div class="col" tabindex="0" data-tip="${esc(tip)}"><div class="stack-col" style="height:${ratio ? (s ? 100 : 0) : (s / max) * 100}%">${types
          .filter((t) => c.mix?.types[t].sales > 0)
          .reverse()
          .map((t) => `<i style="flex:${c.mix.types[t].sales};background:${TYPE_COLORS[t]}"></i>`)
          .join('')}</div></div>`;
      })
      .join('')}</div>
    <div class="xs">${cols.map((c) => `<span>${esc(c.label)}</span>`).join('')}</div></div>`;
}

// 同じ月を前の年と並べる（データのない月は「データなし」）
function yearTable(months, all, yName) {
  const cell = (m) => (months.has(m) ? yen(months.get(m).sales) : '<span class="muted">データなし</span>');
  return `<div class="card"><h2>月ごとの売上を前の年と比べる</h2><table class="mix"><thead><tr><th>月</th><th>${yName(ui.year - 1)}</th><th>${yName(ui.year)}</th></tr></thead><tbody>
    ${all.map((m) => `<tr><th>${Number(m.slice(5))}月</th><td>${cell(`${Number(m.slice(0, 4)) - 1}${m.slice(4)}`)}</td><td>${cell(m)}</td></tr>`).join('')}
  </tbody></table></div>`;
}
