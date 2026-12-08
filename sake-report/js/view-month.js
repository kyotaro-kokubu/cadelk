// 「今月」の画面
import * as store from './cloud-store.js';
import { $, esc, yen, num, bindTips } from './dom.js';
import { derived, today } from './derived.js';
import { monthProgress, addMonths, daysIn } from './progress.js';

let ym = null;

bindTips($('#month'));
$('#month').addEventListener('click', (e) => {
  const b = e.target.closest('[data-month-move]');
  if (!b) return;
  ym = addMonths(ym, Number(b.dataset.monthMove));
  renderMonth();
});

export function renderMonth() {
  const s = store.getState();
  if (!s.ready.invoices) {
    $('#month').innerHTML = '<p class="muted">読み込み中…</p>';
    return;
  }
  const now = today();
  ym ||= now.slice(0, 7);
  const d = derived();
  const r = monthProgress(d.sales, d.purchases.items, ym, now);
  const m = Number(ym.slice(5));
  const same = (n) => (r.current ? `${n}の同じ時点` : n);
  const cmp = (label, v) => `<div class="cmp"><span>${label}</span><b class="${v == null ? 'none' : ''}">${v == null ? 'データなし' : yen(v)}</b></div>`;
  // 大口の取り寄せなど、区分を付けたものがあるときだけ内訳を出す
  const others = Object.entries(r.byUse).filter(([k, v]) => k !== '在庫用' && v);
  const review = s.products.filter((p) => p.needsReview).length;
  const unreg = Number(document.querySelector('.unreg-badge')?.textContent) || 0;
  const todo = [
    d.waiting.length && ['import:buy', `確認待ちの仕入の書類が ${d.waiting.length}件 あります`],
    unreg && ['admin:products', `未登録の商品が ${unreg}件 あります`],
    review && ['admin:review', `要確認の商品が ${review}件 あります`],
  ].filter(Boolean);

  $('#month').innerHTML = `
    <div class="month-nav">
      <button class="btn small" data-month-move="-1" aria-label="前の月">‹</button>
      <b>${ym.slice(0, 4)}年${m}月</b>
      <button class="btn small" data-month-move="1" aria-label="次の月" ${r.current ? 'disabled' : ''}>›</button>
      <span class="muted">金額は税抜</span>
    </div>
    ${todo.map(([to, t]) => `<button class="todo-bar" data-goto="${to}"><span>${t}</span><span aria-hidden="true">›</span></button>`).join('')}
    <div class="two-col">
      <div class="card">
        <div class="card-head"><h2>売上</h2><span class="muted">${r.tanomuOnly ? 'インフォマートは請求後に加わります' : ''}</span></div>
        ${
          r.sales || !r.current
            ? `<p class="big">${yen(r.sales)}</p>`
            : '<p class="big none">まだありません</p><p class="muted">「取込」でタノムの納品書CSVを取り込むと、月の途中の売上が出ます。</p>'
        }
        <div class="cmps">${cmp(same('前月'), r.salesPrev)}${cmp(same('前年'), r.salesLastYear)}</div>
        ${
          r.current && r.day
            ? `<p class="muted note">前月・前年も${r.day}日まで${r.tanomuOnly ? 'のタノムの売上' : ''}で比べています。</p>`
            : ''
        }
      </div>
      <div class="card">
        <div class="card-head"><h2>仕入</h2><span class="muted">確認済みの書類だけ</span></div>
        <p class="big ${r.hasPurchases ? '' : 'none'}">${r.hasPurchases ? yen(r.purchases) : 'まだありません'}</p>
        ${others.length ? `<p class="muted">${others.map(([k, v]) => `うち${k} ${yen(v)}`).join('・')}</p>` : ''}
        <div class="cmps">${cmp(same('前月'), r.purchasesPrev)}</div>
      </div>
    </div>
    ${weekTable(r, m)}
    <div class="card">
      <div class="card-head"><h2>日ごとの累計</h2>
        <span class="legend"><span><i class="ln" style="background:var(--text)"></i>売上</span><span><i class="ln" style="background:var(--accent)"></i>仕入</span><span><i class="ln" style="background:#b9adb1"></i>前月の売上${r.tanomuOnly ? '（タノム）' : ''}</span></span>
      </div>
      ${chart(r)}
    </div>`;
}

function weekTable({ weeks: w, ym }, m) {
  const pm = Number(addMonths(ym, -1).slice(5));
  const cell = (v) => `<td>${v == null ? '<span class="muted">—</span>' : num(v) || 0}</td>`;
  const sales = (x) => (x.state === 'in' ? cell(x.sales) : `<td><span class="muted">${x.state === 'none' ? '未取込' : '—'}</span></td>`);
  const im = w.infomart;
  return `<div class="card"><div class="card-head"><h2>週ごとの売上と仕入</h2><span class="muted">円</span></div>
    <table class="mix weeks"><thead><tr><th>日</th><th>売上</th><th>${pm}月の売上</th><th>仕入</th></tr></thead><tbody>
      ${w.rows.map((x) => `<tr><th>${x.from === x.to ? x.from : `${x.from}〜${x.to}`}日${x.until ? `<small class="muted">${x.until}日まで取込</small>` : ''}</th>${sales(x)}${cell(x.prev)}${cell(x.purchases)}</tr>`).join('')}
      <tr><th>インフォマート<small class="muted">請求後に入ります</small></th>${cell(im.sales || null)}${cell(im.prev || null)}${cell(null)}</tr>
    </tbody><tfoot><tr><th>${m}月の合計</th>${cell(w.total.sales)}${cell(w.total.prev)}${cell(w.total.purchases)}</tr></tfoot></table></div>`;
}

function chart(r) {
  const days = daysIn(r.ym);
  const { sales, purchases, prev } = r.curves;
  const max = niceMax(Math.max(1, ...sales, ...purchases, ...prev));
  const [W, H, L, T, B] = [720, 220, 52, 12, 24];
  const x = (i) => L + ((W - L - 10) * i) / (days - 1);
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const line = (a, color) => {
    const pts = a.slice(0, days);
    if (!pts.length) return '';
    const last = pts.length - 1;
    return `<polyline points="${pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(last)}" cy="${y(pts[last])}" r="4" fill="${color}" stroke="var(--card)" stroke-width="2"/>`;
  };
  const w = (W - L - 10) / (days - 1);
  const tips = Array.from({ length: days }, (_, i) => {
    const t = [`${i + 1}日まで`];
    if (i < sales.length) t.push(`売上 ${yen(sales[i])}`);
    if (i < purchases.length) t.push(`仕入 ${yen(purchases[i])}`);
    if (i < prev.length) t.push(`前月の売上 ${yen(prev[i])}`);
    return `<rect class="hit" x="${x(i) - w / 2}" y="${T}" width="${w}" height="${H - T - B}" data-tip="${esc(t.join('\n'))}"/>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="今月の売上と仕入、前月の売上の日ごとの累計">
    ${[0, 0.5, 1].map((f) => `<line x1="${L}" x2="${W - 10}" y1="${y(max * f)}" y2="${y(max * f)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(max * f) + 4}" text-anchor="end">${man(max * f)}</text>`).join('')}
    ${[1, 10, 20, days].map((n) => `<text x="${x(n - 1)}" y="${H - 6}" text-anchor="${n === days ? 'end' : n === 1 ? 'start' : 'middle'}">${n}日</text>`).join('')}
    ${line(prev, '#b9adb1')}${line(purchases, 'var(--accent)')}${line(sales, 'var(--text)')}${tips}</svg>`;
}
export const man = (v) => (v >= 10000 ? `${(v / 10000).toLocaleString('ja-JP', { maximumFractionDigits: 1 })}万` : num(v));
export function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 3, 4, 5, 6, 8, 10].map((k) => k * p).find((k) => k >= v);
}
