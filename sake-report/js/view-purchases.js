// 「取込」の仕入：読み取り結果の取込・確認・請求書との照合
import * as store from './cloud-store.js';
import { $, esc, yen, num } from './dom.js';
import { derived, today } from './derived.js';
import { USES, checkPurchase, normalizePurchase, orderedFor, parsePurchaseJson } from './purchases.js';

const fail = (e) => {
  console.error(e);
  alert('エラー: ' + (e?.message || e));
};
const edits = new Map(); // 確認待ちの書類で変えた区分（保存前）: id → { 行番号: 区分 }
let message = '';

$('#purchase-input').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  const out = [];
  for (const f of files) {
    try {
      const list = parsePurchaseJson(await f.text());
      const have = new Set(store.getState().purchases.filter((p) => p.status === '確定').map((p) => p.id));
      const fresh = list.filter((p) => !have.has(p.id));
      await store.savePurchases(fresh.map((p) => ({ ...p, status: '確認待ち' })));
      out.push(`${f.name}：${fresh.length}件を確認待ちに入れました${list.length - fresh.length ? `（確認済みと同じ書類 ${list.length - fresh.length}件は飛ばしました）` : ''}`);
    } catch (err) {
      out.push(`${f.name}：${err instanceof SyntaxError ? '読み取り結果のファイル（JSON）ではありません' : err.message}`);
    }
  }
  message = out.join('\n');
  renderPurchases();
});

const useOf = (p, l, i, sale) => edits.get(p.id)?.[i] ?? (l.useManual ? l.use : l.use !== '在庫用' ? l.use : sale ? '取り寄せ' : '在庫用');
const saleNote = (s) => `<small class="warn-text">${Number(s.date.slice(5, 7))}/${Number(s.date.slice(8))} ${esc(s.customer || '')}に${num(s.bottles)}本（${esc(s.name)}）</small>`;

function waitingCard(p, sales) {
  const errors = checkPurchase(p);
  return `<div class="card buy" data-buy="${esc(p.id)}">
    <div class="card-head"><h2>${esc(p.supplier)}</h2><span class="chip">${p.docType}</span></div>
    <p class="muted">${esc(p.date)}${p.slipNo ? `・伝票 ${esc(p.slipNo)}` : ''}${p.file ? `・${esc(p.file)}` : ''}</p>
    <dl class="uses sum"><dt><b>税抜合計</b></dt><dd><b>${yen(p.net)}</b></dd>${
      p.docType === '納品書' && !p.tax && p.total === p.net ? '<dt>消費税</dt><dd>請求書で計算</dd>' : `<dt>消費税</dt><dd>${yen(p.tax)}</dd><dt>合計（税込）</dt><dd>${yen(p.total)}</dd>`
    }</dl>
    ${errors.length ? errors.map((x) => `<p class="reconcile ng">⚠ ${esc(x)}</p>`).join('') : '<p class="reconcile ok">✓ 検算OK（税抜＋消費税＝合計）</p>'}
    ${p.note ? `<p class="muted">${esc(p.note)}</p>` : ''}
    ${
      p.lines.length
        ? `<p class="muted">明細（${p.lines.length}行・${num(p.lines.reduce((s, l) => s + l.qty, 0))}本）　区分はタップで変えられます</p><ul class="simple">${p.lines
            .map((l, i) => {
              const sale = p.docType === '納品書' ? orderedFor(l, sales, { siblings: p.lines }) : null;
              const use = useOf(p, l, i, sale);
              return `<li><div>${esc(l.name)} ×${num(l.qty)} <small class="muted">${yen(l.amount)}</small>${sale ? `<br>${saleNote(sale)}` : ''}</div>
              <button class="chip use u${USES.indexOf(use)}" data-use="${i}" data-now="${use}">${use}</button></li>`;
            })
            .join('')}</ul>`
        : ''
    }
    <div class="row end"><button class="btn small danger" data-buy-del>削除</button><button class="btn" data-buy-edit>直す</button>
    <button class="btn primary" data-buy-ok>${errors.length ? 'このまま保存' : '合計が合っているので保存'}</button></div>
  </div>`;
}

export function renderPurchases() {
  const s = store.getState();
  const d = derived();
  const confirmed = s.purchases.filter((p) => p.status === '確定').sort((a, b) => b.date.localeCompare(a.date));
  const byMonth = Map.groupBy ? Map.groupBy(confirmed, (p) => p.date.slice(0, 7)) : confirmed.reduce((m, p) => m.set(p.date.slice(0, 7), [...(m.get(p.date.slice(0, 7)) || []), p]), new Map());
  const open = new Set([...document.querySelectorAll('#purchases details[open]')].map((x) => x.dataset.month));
  const { diffs, matched } = d.purchases;
  $('#purchase-message').textContent = message;
  $('#purchases').innerHTML = `
    ${d.waiting.length ? `<h3 class="sec">確認待ち <small>${d.waiting.length}件</small></h3>${d.waiting.map((p) => waitingCard(p, d.sales)).join('')}` : ''}
    ${
      d.late.length
        ? `<div class="card attention"><h2>取り寄せかもしれない明細 <small>${d.late.length}件</small></h2><p class="muted">保存したあとに、前後2週間で同じ本数・似た名前の売上が見つかりました。</p><ul class="simple">${d.late
            .map((x) => `<li><div>${esc(x.name)} ×${num(x.qty)} <small class="muted">${esc(x.supplier)} ${esc(x.date.slice(5))}</small><br>${saleNote(x.sale)}</div>
            <span class="pair-btn"><button class="btn small" data-late="${esc(x.purchaseId)}" data-i="${x.index}" data-to="取り寄せ">取り寄せ</button><button class="btn small" data-late="${esc(x.purchaseId)}" data-i="${x.index}" data-to="在庫用">在庫用のまま</button></span></li>`)
            .join('')}</ul></div>`
        : ''
    }
    <div class="card"><h2>請求書との照合</h2>${
      !confirmed.some((p) => p.docType === '請求書')
        ? '<p class="muted">仕入先の請求書を保存すると、納品書と伝票番号で照合します。</p>'
        : diffs.length
          ? `<p class="reconcile ng">⚠ 確認が必要な伝票が${diffs.length}件あります（一致 ${matched}件）</p><ul class="simple">${diffs
              .map((x) => `<li><div>${esc(x.supplier)}・伝票 ${esc(x.slipNo || 'なし')} <small class="muted">${esc(x.date)}</small><br><small class="warn-text">${x.kind}：納品書 ${yen(x.note)}${x.invoice == null ? '' : ` ／ 請求書 ${yen(x.invoice)}（請求書の金額で数えています）`}</small></div></li>`)
              .join('')}</ul>`
          : `<p class="reconcile ok">✓ 納品書と請求書の伝票 ${matched}件が一致しています</p>`
    }</div>
    <div class="card"><h2>保存済みの仕入</h2>${
      confirmed.length
        ? [...byMonth]
            .map(
              ([m, list]) => `<details class="month" data-month="${m}" ${open.has(m) ? 'open' : ''}><summary><span class="m-label">${m.slice(0, 4)}年${Number(m.slice(5))}月</span><span class="m-meta">${list.length}件</span></summary><ul class="simple">${list
                .map((p) => `<li data-buy="${esc(p.id)}"><div>${esc(p.supplier)} <span class="chip">${p.docType}</span><br><small class="muted">${esc(p.date)}・${p.slipNo ? `伝票 ${esc(p.slipNo)}・` : ''}税抜 ${yen(p.net)}</small></div><button class="btn small" data-buy-back>確認に戻す</button></li>`)
                .join('')}</ul></details>`,
            )
            .join('')
        : '<p class="muted">まだありません</p>'
    }</div>`;
}

$('#purchases').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const p = store.getState().purchases.find((x) => x.id === (b.dataset.late || b.closest('[data-buy]')?.dataset.buy));
  if (!p) return;
  try {
    if (b.dataset.late) {
      const lines = p.lines.map((l, i) => (i === Number(b.dataset.i) ? { ...l, use: b.dataset.to, useManual: true } : l));
      await store.savePurchases([{ ...p, lines }]);
    } else if (b.dataset.use) {
      edits.set(p.id, { ...edits.get(p.id), [b.dataset.use]: USES[(USES.indexOf(b.dataset.now) + 1) % USES.length] });
      renderPurchases();
    } else if ('buyOk' in b.dataset) {
      const errors = checkPurchase(p);
      if (errors.length && !confirm(`${errors.join('\n')}\n\nこのまま保存しますか？（税抜合計 ${yen(p.net)} で数えます）`)) return;
      const { sales } = derived();
      const mine = edits.get(p.id) || {};
      const lines = p.lines.map((l, i) => {
        const use = useOf(p, l, i, p.docType === '納品書' ? orderedFor(l, sales, { siblings: p.lines }) : null);
        return { ...l, use, useManual: l.useManual || i in mine || use !== '在庫用' };
      });
      await store.savePurchases([{ ...p, lines, status: '確定' }]);
      edits.delete(p.id);
    } else if ('buyBack' in b.dataset) await store.savePurchases([{ ...p, status: '確認待ち' }]);
    else if ('buyDel' in b.dataset) {
      if (confirm(`${p.supplier} ${p.date} の${p.docType}を削除しますか？`)) await store.deletePurchase(p.id);
    } else if ('buyEdit' in b.dataset) openDialog(p);
  } catch (err) {
    fail(err);
  }
});

// ---- 手で入力・直す ----
const dlg = $('#purchase-dialog');
const form = $('#purchase-form');
let editing = null;
function openDialog(p) {
  editing = p;
  $('#pu-title').textContent = p ? '仕入の書類を直す' : '仕入を手で入力';
  const v = p || { docType: '納品書', date: today() };
  for (const k of ['supplier', 'docType', 'slipNo', 'net', 'tax', 'total']) form[k].value = v[k] ?? '';
  form.date.value = v.date.replaceAll('/', '-');
  $('#supplier-list').innerHTML = [...new Set(store.getState().purchases.map((x) => x.supplier))].map((x) => `<option value="${esc(x)}">`).join('');
  dlg.returnValue = '';
  dlg.showModal();
}
$('#purchase-add').addEventListener('click', () => openDialog(null));
// 合計だけわからないときのために、税抜を入れたら10%で埋める（書類の数字に直せる）
form.net.addEventListener('change', () => {
  const net = Number(form.net.value) || 0;
  if (!form.tax.value) form.tax.value = Math.floor(net / 10);
  if (!form.total.value) form.total.value = net + Number(form.tax.value);
});
dlg.addEventListener('close', async () => {
  if (dlg.returnValue !== 'ok') return;
  try {
    const v = Object.fromEntries(new FormData(form));
    const next = normalizePurchase({ ...(editing || {}), ...v, id: editing?.id });
    if (!editing && store.getState().purchases.some((x) => x.id === next.id)) throw new Error('同じ仕入先・伝票番号の書類がすでにあります');
    // 書類全体の日付・番号を直したら、それを引き継いでいた明細も直す
    if (editing) next.lines = next.lines.map((l) => ({ ...l, date: l.date === editing.date ? next.date : l.date, slipNo: l.slipNo === editing.slipNo ? next.slipNo : l.slipNo }));
    await store.savePurchases([next]);
  } catch (err) {
    fail(err);
  }
});
