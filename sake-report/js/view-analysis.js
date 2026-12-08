// 「分析」：売上と在庫のつり合い、動いていない在庫、打ち分け、商品・取引先の上位（税抜）
import * as store from './cloud-store.js';
import { $, esc, yen, num, bindTips } from './dom.js';
import { ALL_TYPES, NO_TYPE, NOT_WINE, TYPES, TYPE_COLORS } from './style.js';
import { monthlyMix, monthsOf, ranking, stockBalance, sumMonths, yearOf } from './mix.js';
import { derived, today } from './derived.js';
import { man, niceMax } from './view-month.js';

const ui = { period: 'fiscal', year: null, month: '', compare: false };
const root = $('#analysis');
bindTips(root);
root.addEventListener('click', (e) => {
  const b = e.target.closest('[data-an]');
  if (!b) return;
  [ui.period, ui.year, ui.month] = [b.dataset.an, null, ''];
  renderAnalysis();
});
root.addEventListener('change', (e) => {
  if (e.target.id === 'an-year') [ui.year, ui.month] = [Number(e.target.value), ''];
  else if (e.target.id === 'an-month') ui.month = e.target.value;
  else return;
  renderAnalysis();
});
root.addEventListener('toggle', (e) => e.target.id === 'an-compare' && (ui.compare = e.target.open), true);

const dot = (t) => `<i class="dot" style="background:${TYPE_COLORS[t]}"></i>`;
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;

export function renderAnalysis() {
  const { lines, invoices, ready, stock } = store.getState();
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
  // 在庫と比べるのは、請求が済んだ直近3か月（今月は途中なので入れない）
  const recent = [...months.keys()].filter((m) => m < today().slice(0, 7)).sort().slice(-3);
  const bal = stock && recent.length ? stockBalance(stock.items, derived().sold, store.findProduct, recent, `${recent[0]}/01`) : null;
  const left = new Map((bal?.items || []).map((x) => [x.id, x.bottles]));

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
  const wineTypes = [...TYPES, NO_TYPE];
  const wine = wineTypes.reduce((s, t) => s + total.types[t].sales, 0);
  const wineBottles = wineTypes.reduce((s, t) => s + total.types[t].bottles, 0);
  const shown = ALL_TYPES.filter((t) => TYPES.includes(t) || total.types[t].sales || total.types[t].bottles);
  const kpi = (l, v, s) => `<div class="card kpi"><span class="muted">${l}</span><b>${v}</b><span class="muted">${s}</span></div>`;
  const topC = rank.customers.slice(0, 10);

  root.innerHTML = `
    ${balanceCards(bal, stock, recent)}
    <h3 class="sec">売れ方</h3>
    <div class="an-controls">
      <div class="seg">${[['fiscal', '年度 4〜3月'], ['calendar', '暦年 1〜12月']].map(([v, t]) => `<button data-an="${v}" class="${ui.period === v ? 'on' : ''}">${t}</button>`).join('')}</div>
      <select id="an-year" aria-label="年">${years.map((y) => `<option value="${y}" ${y === ui.year ? 'selected' : ''}>${yName(y)}</option>`).join('')}</select>
      <select id="an-month" aria-label="月"><option value="">全部の月</option>${withData.map((m) => `<option value="${m}" ${m === ui.month ? 'selected' : ''}>${Number(m.slice(5))}月</option>`).join('')}</select>
    </div>
    <div class="kpis three">
      ${kpi(`${label}の売上（税抜）`, yen(total.sales), hasBefore ? `前年の同じ期間 ${yen(sumMonths(months, before).sales)}` : `${keys.length}か月分`)}
      ${kpi('ワインの売上', yen(wine), `売上の${pct(wine, total.sales)}`)}
      ${kpi('ワインの本数', `${num(wineBottles)}本`, wineBottles ? `1本あたり ${yen(Math.round(wine / wineBottles))}` : '')}
    </div>
    <div class="two-col">
      <div class="card">
        <div class="card-head"><h2>${yName(ui.year)} 月別の売上</h2></div>
        <p class="legend">${shown.map((t) => `<span>${dot(t)}${t}</span>`).join('')}</p>
        ${columns(all.map((m) => ({ label: `${Number(m.slice(5))}月`, mix: months.get(m) })))}
      </div>
      <div class="card">
        <h2>${label}の打ち分け</h2>
        <table class="mix"><thead><tr><th>タイプ</th><th>売上</th><th>構成比</th><th>本数</th></tr></thead><tbody>
          ${shown.map((t) => `<tr><th>${dot(t)}${t}</th><td>${yen(total.types[t].sales)}</td><td>${t === NOT_WINE ? '—' : pct(total.types[t].sales, wine)}</td><td>${num(total.types[t].bottles)}本</td></tr>`).join('')}
        </tbody></table>
        <p class="muted note">構成比はワインの中での割合です。赤微泡は泡に入れています（坂田さんに確認中）。「ワイン以外」はビール・リキュール・シェリー・甘口・ノンアル・食品・送料など。</p>
      </div>
    </div>
    <div class="two-col">
      <div class="card"><h2>よく売れた商品 上位（売上）</h2><ul class="simple rank">${rank.products
        .slice(0, 15)
        .map((p) => `<li><div>${dot(p.type)}${esc(p.name)}</div><span class="v"><b>${yen(p.sales)}</b><small class="muted">${num(p.bottles)}本${left.has(p.id) ? `・在庫 ${num(left.get(p.id))}本` : ''}</small></span></li>`)
        .join('')}</ul></div>
      <div class="card"><h2>取引先別の売上 上位</h2><ul class="bars">${topC
        .map((c) => `<li><span class="nm">${esc(c.name)}</span><i><b style="width:${Math.max(1, (c.sales / topC[0].sales) * 100)}%"></b></i><span class="v">${yen(c.sales)}</span></li>`)
        .join('')}</ul></div>
    </div>
    <details class="card" id="an-compare" ${ui.compare ? 'open' : ''}><summary>年ごとに比べる</summary>
      <h2>年ごとの構成比（ワインの売上）</h2>
      ${columns([...years].reverse().map((y) => {
        const ks = monthsOf(y, ui.period).filter((m) => months.has(m));
        return { label: `${yName(y)}（${ks.length}か月）`, mix: sumMonths(months, ks) };
      }), true)}
      ${yearTable(months, all, yName)}
    </details>`;
}

// 何を厚く仕入れ、何を控えるかを見るところ。数字だけを出し、多い・少ないの判断は書かない
function balanceCards(bal, stock, recent) {
  if (!bal) return '<div class="card"><h2>売上と在庫のつり合い</h2><p class="muted">「管理」の「商品」でタノムの商品CSVを取り込むと、タイプごとの在庫と売上を並べて見られます。</p></div>';
  const { types, all, idle } = bal;
  const shown = [...TYPES, NO_TYPE].filter((t) => TYPES.includes(t) || types[t].sales || types[t].stock);
  const bar = (a, b, cls) => `<td>${pct(a, b)}<i class="pb ${cls}"><b style="width:${b ? Math.max(0, (a / b) * 100) : 0}%"></b></i></td>`;
  const span = (t) => (t.bottles > 0 ? `${((t.stock / t.bottles) * recent.length).toFixed(1)}か月分` : '—');
  const ms = `${Number(recent[0].slice(5))}〜${Number(recent.at(-1).slice(5))}月`;
  const row = (x) => `<li><div>${dot(x.type)}${esc(x.name)}${x.sale ? ' <span class="chip">特価品</span>' : ''}<br><small class="muted">${x.last ? `最後の売上 ${x.last.slice(0, 4)}年${Number(x.last.slice(5, 7))}月` : '売上の記録なし'}</small></div><span class="v"><b>${num(x.bottles)}本</b><small class="muted">${yen(x.value)}</small></span></li>`;
  return `<div class="two-col">
    <div class="card">
      <div class="card-head"><h2>売上と在庫のつり合い</h2><span class="muted">${md(stock.date)} の在庫・${recent.length > 1 ? ms : `${Number(recent[0].slice(5))}月`}の売上</span></div>
      <table class="mix"><thead><tr><th>タイプ</th><th>売上の割合</th><th>在庫の割合</th><th>今の在庫</th></tr></thead><tbody>
        ${shown.map((t) => `<tr><th>${dot(t)}${t}</th>${bar(types[t].sales, all.sales, 'out')}${bar(types[t].value, all.value, 'in')}<td>${span(types[t])}<small class="muted">${num(types[t].stock)}本</small></td></tr>`).join('')}
      </tbody><tfoot><tr><th>合計</th><td></td><td></td><td>${span(all)}<small class="muted">${num(all.stock)}本</small></td></tr></tfoot></table>
      <p class="muted note">ワインだけ。割合は金額（在庫はタノムの売値）、「か月分」は本数で計算しています。在庫数が空欄の商品は入っていません。</p>
    </div>
    <div class="card">
      <div class="card-head"><h2>在庫があって動いていないワイン</h2><span class="muted">${num(idle.length)}商品</span></div>
      <p class="muted">${Number(recent[0].slice(5))}月から一度も売れていないもの。金額の大きい順（入荷したばかりの商品も出ます）。</p>
      <ul class="simple rank">${idle.slice(0, 8).map(row).join('')}</ul>
      ${idle.length > 8 ? `<details><summary>残り ${num(idle.length - 8)}商品</summary><ul class="simple rank">${idle.slice(8).map(row).join('')}</ul></details>` : ''}
    </div>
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
  return `<h2>月ごとの売上を前の年と比べる</h2><table class="mix"><thead><tr><th>月</th><th>${yName(ui.year - 1)}</th><th>${yName(ui.year)}</th></tr></thead><tbody>
    ${all.map((m) => `<tr><th>${Number(m.slice(5))}月</th><td>${cell(`${Number(m.slice(0, 4)) - 1}${m.slice(4)}`)}</td><td>${cell(m)}</td></tr>`).join('')}
  </tbody></table>`;
}
