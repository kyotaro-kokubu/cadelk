// 「取込」の仕入：読み取り結果の取込・確認・請求書との照合
import * as store from './cloud-store.js';
import { $, esc, yen, num } from './dom.js';
import { derived, today } from './derived.js';
import { USES, checkPurchase, normalizePurchase, parsePurchaseJson, planImport } from './purchases.js';

const fail = (e) => {
  console.error(e);
  alert('エラー: ' + (e?.message || e));
};
const edits = new Map(); // 確認待ちの書類で変えた区分（保存前）: id → { 行番号: 区分 }
// 取込の結果。毎晩の自動取込（ブラウザ操作）もこの表示と data-* を読むので、形を変えるときは README も直す
let result = { state: '', text: '', saved: 0, waiting: 0, skipped: 0 };

function renderResult() {
  const el = $('#purchase-message');
  el.textContent = result.text;
  for (const k of ['state', 'saved', 'waiting', 'skipped']) el.dataset[k] = result[k];
  for (const x of [$('#purchase-input'), $('#purchase-paste-ok')]) x.disabled = result.state === 'working';
}

// sources: [{ label, read }]（ファイルか貼り付け）
async function importPurchases(sources) {
  const auto = $('#purchase-auto').checked;
  const total = { save: [], waiting: [], skipped: [] };
  const errors = [];
  result = { state: 'working', text: '取り込んでいます…', saved: 0, waiting: 0, skipped: 0 };
  renderResult();
  for (const { label, read } of sources) {
    try {
      const list = parsePurchaseJson(await read());
      const plan = planImport(list, await store.fetchPurchases(), auto);
      await store.savePurchases([...plan.save, ...plan.waiting.filter((x) => !x.kept)].map((x) => x.p));
      for (const k of Object.keys(total)) total[k].push(...plan[k]);
    } catch (err) {
      console.error(err);
      errors.push(`${label}：${err instanceof SyntaxError ? '読み取り結果（JSON）として読めません' : err.code === 'unavailable' ? '通信できないため取り込めませんでした' : err.message}`);
    }
  }
  const rows = (list) => list.map(({ p, reasons }) => `・${p.supplier} ${p.docType} ${p.date}${p.slipNo ? ` 伝票 ${p.slipNo}` : ''}${reasons.length ? `：${reasons.join('、')}` : ''}`);
  const { save, waiting, skipped } = total;
  const text = [
    ...errors.map((x) => `エラー：${x}`),
    `保存した件数：${save.length}件`, ...rows(save),
    `確認待ちの件数：${waiting.length}件`, ...rows(waiting),
    ...(skipped.length ? [`取り込まなかった件数：${skipped.length}件`, ...rows(skipped)] : []),
  ].join('\n');
  result = { state: errors.length ? 'error' : 'done', text, saved: save.length, waiting: waiting.length, skipped: skipped.length };
  renderPurchases();
  return !errors.length;
}

$('#purchase-input').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) importPurchases(files.map((f) => ({ label: f.name, read: () => f.text() })));
});
$('#purchase-paste-ok').addEventListener('click', async () => {
  const box = $('#purchase-paste');
  const text = box.value;
  if (text.trim() && (await importPurchases([{ label: '貼り付け', read: () => text }])) && box.value === text) box.value = '';
});

const useOf = (p, l, i) => edits.get(p.id)?.[i] ?? l.use;

function waitingCard(p) {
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
        ? `<p class="muted">明細（${p.lines.length}行・${num(p.lines.reduce((s, l) => s + l.qty, 0))}本）　大口の取り寄せや直送のときだけ、右のボタンで区分を変えます</p><ul class="simple">${p.lines
            .map((l, i) => {
              const use = useOf(p, l, i);
              return `<li><div>${esc(l.name)} ×${num(l.qty)} <small class="muted">${yen(l.amount)}</small></div>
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
  renderResult();
  $('#purchases').innerHTML = `
    ${d.waiting.length ? `<h3 class="sec">確認待ち <small>${d.waiting.length}件</small></h3>${d.waiting.map(waitingCard).join('')}` : ''}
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
                .map((p) => `<li data-buy="${esc(p.id)}"><div>${esc(p.supplier)} <span class="chip">${p.docType}</span>${p.autoSaved ? ' <span class="chip ok">自動保存</span>' : ''}<br><small class="muted">${esc(p.date)}・${p.slipNo ? `伝票 ${esc(p.slipNo)}・` : ''}税抜 ${yen(p.net)}</small></div><button class="btn small" data-buy-back>確認に戻す</button></li>`)
                .join('')}</ul></details>`,
            )
            .join('')
        : '<p class="muted">まだありません</p>'
    }</div>`;
}

$('#purchases').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const p = store.getState().purchases.find((x) => x.id === b.closest('[data-buy]')?.dataset.buy);
  if (!p) return;
  try {
    if (b.dataset.use) {
      edits.set(p.id, { ...edits.get(p.id), [b.dataset.use]: USES[(USES.indexOf(b.dataset.now) + 1) % USES.length] });
      renderPurchases();
    } else if ('buyOk' in b.dataset) {
      const errors = checkPurchase(p);
      if (errors.length && !confirm(`${errors.join('\n')}\n\nこのまま保存しますか？（税抜合計 ${yen(p.net)} で数えます）`)) return;
      const lines = p.lines.map((l, i) => ({ ...l, use: useOf(p, l, i) }));
      await store.savePurchases([{ ...p, lines, status: '確定', autoSaved: false }]);
      edits.delete(p.id);
    } else if ('buyBack' in b.dataset) await store.savePurchases([{ ...p, status: '確認待ち', autoSaved: false }]);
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
