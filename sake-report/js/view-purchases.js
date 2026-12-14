// 「取込」の仕入：読み取り結果の取込・確認・請求書との照合・原本
import * as store from './cloud-store.js';
import { $, esc, yen, num } from './dom.js';
import { derived, today } from './derived.js';
import { USES, originalFileName, checkPurchase, normalizePurchase, parsePurchaseJson, planImport, downloadPeriods, downloadPlan, downloadCsv } from './purchases.js';
import { uploadOriginal, fillOriginalLinks, cachedUrl, originalBytes } from './originals.js';
import { makeZip } from './zip.js';

const fail = (e) => {
  console.error(e);
  alert('エラー: ' + (e?.message || e));
};
const edits = new Map(); // 確認待ちの書類で変えた区分（保存前）: id → { 行番号: 区分 }
const openBuys = new Set(); // 明細を開いている保存済みの書類
// 取込の結果。毎晩の自動取込（ブラウザ操作）もこの表示と data-* を読むので、形を変えるときは README も直す
let result = { state: '', text: '', saved: 0, waiting: 0, skipped: 0, originals: 0 };
let buyTab = '請求書'; // 保存済みの仕入で見ている種類（請求書＝最終、納品書＝途中の速報）
// 請求書の金額の表示（excl＝税抜、incl＝税込）。納品書は税抜しか載っていないことがあるので、いつも税抜。選んだ方を端末に覚える
const TAX_PREF = 'cadelk.pref.buyTax';
let buyTax = 'excl';
try {
  if (localStorage.getItem(TAX_PREF) === 'incl') buyTax = 'incl';
} catch {} // 保存できないブラウザでは毎回税抜から
let zipMsg = '';
let zipBusy = false;

function renderResult() {
  const el = $('#purchase-message');
  el.textContent = result.text;
  for (const k of ['state', 'saved', 'waiting', 'skipped', 'originals']) el.dataset[k] = result[k];
  for (const x of [$('#purchase-input'), $('#purchase-paste-ok'), $('#purchase-originals')]) x.disabled = result.state === 'working';
}
function renderOriginalsPicked() {
  const files = [...$('#purchase-originals').files];
  $('#purchase-originals-picked').textContent = files.length ? `原本 ${files.length}件を選んでいます：${files.map((f) => f.name).join('、')}` : '';
}
$('#purchase-originals').addEventListener('change', renderOriginalsPicked);

// 読み取り結果の書類に、一緒に選んだ原本を付ける（JSON の file と同じ名前のファイル）
// targets: [{ doc, name }]。原本がまだない書類だけ。付けたものを返す
async function attachOriginals(targets, byName, report) {
  const out = [];
  const uploads = new Map();
  for (const { doc, name } of targets) {
    if (doc.original?.path || !name) continue;
    const hits = byName.get(name) || [];
    if (hits.length !== 1) {
      report.missing.push(`・${doc.supplier} ${doc.docType} ${doc.date}：${hits.length ? `同じ名前の原本が${hits.length}件あり、どれか決められません` : `原本「${name}」が選ばれていません`}`);
      continue;
    }
    report.used.add(hits[0]);
    try {
      if (!uploads.has(hits[0])) uploads.set(hits[0], uploadOriginal(hits[0], doc));
      out.push({ ...doc, original: await uploads.get(hits[0]) });
      report.saved.push(`・${doc.supplier} ${doc.docType} ${doc.date}`);
    } catch (err) {
      console.error(err);
      uploads.delete(hits[0]);
      report.missing.push(`・${doc.supplier} ${doc.docType} ${doc.date}：原本を保存できませんでした（${err.code === 'storage/unauthorized' ? '権限がありません' : err.message}）`);
    }
  }
  return out;
}

// sources: [{ label, read }]（ファイルか貼り付け）
async function importPurchases(sources) {
  const auto = $('#purchase-auto').checked;
  const picked = [...$('#purchase-originals').files];
  const byName = new Map();
  for (const f of picked) byName.set(f.name, [...(byName.get(f.name) || []), f]);
  const total = { save: [], waiting: [], skipped: [] };
  const orig = { saved: [], missing: [], used: new Set() };
  const errors = [];
  result = { state: 'working', text: '取り込んでいます…', saved: 0, waiting: 0, skipped: 0, originals: 0 };
  renderResult();
  for (const { label, read } of sources) {
    try {
      const list = parsePurchaseJson(await read());
      const plan = planImport(list, await store.fetchPurchases(), auto);
      let docs = [...plan.save, ...plan.waiting.filter((x) => !x.kept)].map((x) => x.p);
      if (picked.length) {
        // 新しく入れる書類に加えて、すでにある同じ書類で原本がまだないものにも付ける
        const added = await attachOriginals(docs.map((doc) => ({ doc, name: doc.file })), byName, orig);
        docs = docs.map((d) => added.find((x) => x.id === d.id) || d);
        const olds = [
          ...plan.waiting.filter((x) => x.kept).map((x) => ({ doc: x.p, name: x.src.file })),
          ...plan.skipped.filter((x) => x.dup && x.dup.net === x.p.net && x.dup.total === x.p.total).map((x) => ({ doc: x.dup, name: x.p.file })),
        ];
        docs.push(...(await attachOriginals(olds, byName, orig)));
      }
      await store.savePurchases(docs);
      for (const k of Object.keys(total)) total[k].push(...plan[k]);
    } catch (err) {
      console.error(err);
      errors.push(`${label}：${err instanceof SyntaxError ? '読み取り結果（JSON）として読めません' : err.code === 'unavailable' ? '通信できないため取り込めませんでした' : err.message}`);
    }
  }
  const rows = (list) => list.map(({ p, reasons }) => `・${p.supplier} ${p.docType} ${p.date}${p.slipNo ? ` 伝票 ${p.slipNo}` : ''}${reasons.length ? `：${reasons.join('、')}` : ''}`);
  const { save, waiting, skipped } = total;
  const unused = picked.filter((f) => !orig.used.has(f));
  const text = [
    ...errors.map((x) => `エラー：${x}`),
    `保存した件数：${save.length}件`, ...rows(save),
    `確認待ちの件数：${waiting.length}件`, ...rows(waiting),
    ...(skipped.length ? [`取り込まなかった件数：${skipped.length}件`, ...rows(skipped)] : []),
    ...(picked.length ? [`原本を付けた件数：${orig.saved.length}件`, ...orig.saved] : []),
    ...(orig.missing.length ? [`原本を付けられなかった書類：${orig.missing.length}件`, ...orig.missing] : []),
    ...(unused.length ? [`使わなかった原本：${unused.map((f) => f.name).join('、')}`] : []),
  ].join('\n');
  result = { state: errors.length ? 'error' : 'done', text, saved: save.length, waiting: waiting.length, skipped: skipped.length, originals: orig.saved.length };
  if (!errors.length) {
    $('#purchase-originals').value = '';
    renderOriginalsPicked();
  }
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
const md = (d) => String(d || '').slice(5);

// 原本のボタン（見る・付ける）
function originalButtons(p) {
  return p.original?.path
    ? `<a class="btn small" data-orig="${esc(p.original.path)}" href="${esc(cachedUrl(p.original.path) || '#')}" target="_blank" rel="noopener">原本を見る</a><button class="btn small" data-orig-attach>原本を付け直す</button>`
    : '<button class="btn small" data-orig-attach>原本を付ける</button>';
}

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
    <div class="row">${originalButtons(p)}</div>
    <div class="row end"><button class="btn small danger" data-buy-del>削除</button><button class="btn" data-buy-edit>直す</button>
    <button class="btn primary" data-buy-ok>${errors.length ? 'このまま保存' : '合計が合っているので保存'}</button></div>
  </div>`;
}

// 保存済みの書類1件の明細（開いたときだけ描画）
function buyBody(p) {
  const lines = p.lines.length
    ? `<ul class="lines">${p.lines
        .map(
          (l) => `<li><div class="ln-name">${esc(l.name)}</div><div class="ln-meta"><span>${esc(md(l.date))}</span>${
            l.slipNo && l.slipNo !== p.slipNo ? `<span>伝票 ${esc(l.slipNo)}</span>` : ''
          }<span>×${num(l.qty)}</span>${l.unitPrice ? `<span>@${yen(l.unitPrice)}</span>` : ''}<span>${yen(l.amount)}</span>${l.use !== '在庫用' ? `<span class="chip">${esc(l.use)}</span>` : ''}</div></li>`,
        )
        .join('')}</ul>`
    : '<p class="muted">明細はありません（合計額だけの書類）</p>';
  return `${lines}${p.docType === '請求書' && buyTax === 'incl' && p.lines.length ? '<p class="muted">明細の金額は税抜です（税込は合計だけが請求書に載っています）</p>' : ''}
    <dl class="inv-sum"><dt>小計（税抜）</dt><dd>${yen(p.net)}</dd>${
      p.docType === '納品書' && !p.tax && p.total === p.net ? '<dt>消費税</dt><dd>請求書で計算</dd>' : `<dt>消費税</dt><dd>${yen(p.tax)}</dd><dt class="grand">合計（税込）</dt><dd class="grand">${yen(p.total)}</dd>`
    }</dl>
    ${p.note ? `<p class="muted">${esc(p.note)}</p>` : ''}
    <div class="row end">${originalButtons(p)}<button class="btn small" data-buy-back>確認に戻す</button></div>`;
}

// 納品書の消込の状態（請求書と突き合わせた結果）
const NOTE_CHIP = { 消込済み: ['ok', '消込済み'], 金額が違う: ['warn', '消込済み・金額が違う'], 請求書にない: ['warn', '請求書にない'], 請求待ち: ['', '請求待ち'] };
const sumNet = (list) => list.reduce((t, p) => t + p.net, 0);
// 税込は請求書に書かれた合計をそのまま使う（税率から計算すると、端数処理の違いで1円ずれることがある）
const invoiceAmount = (list) => (buyTax === 'incl' ? `税込 ${yen(list.reduce((t, p) => t + p.total, 0))}` : `税抜 ${yen(sumNet(list))}`);
const rowAmount = (p) => (p.docType === '請求書' ? invoiceAmount([p]) + (buyTax === 'incl' && !p.tax ? '（消費税の記載なし）' : '') : `税抜 ${yen(p.net)}`);

function buyRow(p, notes) {
  const [cls, label] = (p.docType === '納品書' && NOTE_CHIP[notes.get(p.id)?.state]) || [];
  const id = esc(p.id);
  return `<div class="inv-wrap" data-buy="${id}"><details class="inv" data-buy="${id}" ${openBuys.has(p.id) ? 'open' : ''}><summary><div class="inv-head"><b>${esc(md(p.date))}</b> ${esc(p.supplier)}${
    label ? ` <span class="chip ${cls}">${label}</span>` : ''
  }${p.autoSaved ? ' <span class="chip ok">自動保存</span>' : ''}<br><small class="muted">${p.slipNo ? `伝票 ${esc(p.slipNo)} ／ ` : ''}${p.lines.length}明細 ／ ${rowAmount(p)}</small></div></summary>
    <div class="inv-body">${openBuys.has(p.id) ? buyBody(p) : ''}</div></details>${
      p.original?.path ? '<button class="btn small inv-dl" data-orig-dl>ダウンロード</button>' : '<button class="btn small inv-dl none" data-orig-attach>原本を付ける</button>'
    }</div>`;
}

// 月の見出し。納品書は請求書が届くまでの速報なので、請求書とは足さない
function monthMeta(list, notes) {
  if (buyTab === '請求書') return `${list.length}件 ／ ${invoiceAmount(list)}`;
  const wait = list.filter((p) => notes.get(p.id)?.state === '請求待ち');
  const check = list.filter((p) => ['金額が違う', '請求書にない'].includes(notes.get(p.id)?.state)).length;
  return `${list.length}件 ／ ${wait.length ? `請求待ち ${wait.length}件 ${yen(sumNet(wait))}` : check ? `要確認 ${check}件` : 'すべて消込済み'}`;
}

function savedCard(confirmed, notes) {
  const shown = confirmed.filter((p) => p.docType === buyTab);
  const byMonth = shown.reduce((m, p) => m.set(p.date.slice(0, 7), [...(m.get(p.date.slice(0, 7)) || []), p]), new Map());
  const open = new Set([...document.querySelectorAll('#purchases details.month[open]')].map((x) => x.dataset.month));
  const period = $('#orig-period')?.value;
  const periods = downloadPeriods(confirmed, buyTab);
  return `<div class="card"><h2>保存済みの仕入</h2>
    <div class="seg wide-seg" id="buy-type">${['請求書', '納品書']
      .map((t) => `<button data-v="${t}" class="${t === buyTab ? 'on' : ''}" aria-pressed="${t === buyTab}">${t} <small>${confirmed.filter((p) => p.docType === t).length}件</small></button>`)
      .join('')}</div>
    <p class="muted">${
      buyTab === '請求書'
        ? '最終の金額です。確定申告にはこちらを使います。'
        : '請求書が届くまでの速報です。請求書が届くと消し込み、仕入には請求書の分だけを数えます。「請求待ち」は、まだ請求書が届いていないものです。'
    }</p>${
      buyTab === '請求書'
        ? `<div class="ctl buy-tax"><span>金額</span><div class="seg" id="buy-tax">${[['excl', '税抜'], ['incl', '税込']]
            .map(([v, t]) => `<button data-v="${v}" class="${v === buyTax ? 'on' : ''}" aria-pressed="${v === buyTax}">${t}</button>`)
            .join('')}</div></div>`
        : ''
    }${
      periods.length
        ? `<div class="row"><select id="orig-period" aria-label="ダウンロードする期間">${periods
            .map((x) => `<option value="${esc(x.key)}" ${x.key === period ? 'selected' : ''}>${esc(x.label)}</option>`)
            .join('')}</select><button class="btn" id="orig-zip" ${zipBusy ? 'disabled' : ''}>${buyTab}をまとめてダウンロード</button></div>
          <p class="muted pre" id="orig-zip-msg" role="status">${esc(zipMsg || `選んだ期間の${buyTab}の原本（PDF・写真）と一覧表（CSV）を1つのZIPにします。`)}</p>`
        : ''
    }${
      shown.length
        ? [...byMonth]
            .map(
              ([m, list]) => `<details class="month" data-month="${m}" ${open.has(m) ? 'open' : ''}><summary><span class="m-label">${m.slice(0, 4)}年${Number(m.slice(5))}月</span><span class="m-meta">${monthMeta(list, notes)}</span></summary><div class="inv-list">${list.map((p) => buyRow(p, notes)).join('')}</div></details>`,
            )
            .join('')
        : `<p class="muted">${buyTab}はまだありません</p>`
    }</div>`;
}

export function renderPurchases() {
  const s = store.getState();
  const d = derived();
  const confirmed = s.purchases.filter((p) => p.status === '確定').sort((a, b) => b.date.localeCompare(a.date) || a.supplier.localeCompare(b.supplier, 'ja'));
  const { diffs, matched, notes } = d.purchases;
  const waitInvoice = confirmed.filter((p) => notes.get(p.id)?.state === '請求待ち').length;
  renderResult();
  $('#purchases').innerHTML = `
    ${d.waiting.length ? `<h3 class="sec">確認待ち <small>${d.waiting.length}件</small></h3>${d.waiting.map(waitingCard).join('')}` : ''}
    <div class="card"><h2>納品書の消込</h2>${
      !confirmed.some((p) => p.docType === '請求書')
        ? '<p class="muted">仕入先の請求書を保存すると、納品書を消し込みます。</p>'
        : diffs.length
          ? `<p class="reconcile ng">⚠ 確認が必要な納品書が${diffs.length}件あります（消込済み ${matched}件）</p><ul class="simple">${diffs
              .map((x) => `<li><div>${esc(x.supplier)}・伝票 ${esc(x.slipNo || 'なし')} <small class="muted">${esc(x.date)}</small><br><small class="warn-text">${x.kind}：納品書 ${yen(x.note)}${x.invoice == null ? '（請求書の金額だけで数えています）' : ` ／ 請求書 ${yen(x.invoice)}（請求書の金額で数えています）`}</small></div></li>`)
              .join('')}</ul>`
          : `<p class="reconcile ok">✓ 納品書 ${matched}件を請求書で消し込みました</p>`
    }${waitInvoice ? `<p class="muted">請求待ちの納品書 ${waitInvoice}件（請求書が届くまで、納品書の金額で数えています）</p>` : ''}</div>
    ${savedCard(confirmed, notes)}`;
  fillOriginalLinks($('#purchases'));
}

$('#purchases').addEventListener(
  'toggle',
  (e) => {
    const el = e.target;
    if (!el.matches?.('details.inv')) return;
    const id = el.dataset.buy;
    if (!el.open) return openBuys.delete(id);
    openBuys.add(id);
    const p = store.getState().purchases.find((x) => x.id === id);
    if (!p) return;
    const body = el.querySelector('.inv-body');
    body.innerHTML = buyBody(p);
    fillOriginalLinks(body);
  },
  true,
);

// 原本を1件ずつ付ける
let attachTo = null;
$('#purchase-original-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const p = store.getState().purchases.find((x) => x.id === attachTo);
  if (!file || !p) return;
  try {
    await store.savePurchases([{ ...p, original: await uploadOriginal(file, p) }]);
  } catch (err) {
    fail(err.code === 'storage/unauthorized' ? new Error('原本を保存する権限がありません') : err);
  }
});

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
const downloadError = (err) => `ダウンロードできませんでした：${err.code === 'storage/unauthorized' ? '権限がありません' : err.message}`;

// 1件だけダウンロード（名前は 日付_仕入先_種類_伝票番号）
async function downloadOne(p, button) {
  button.disabled = true;
  try {
    saveBlob(new Blob([await originalBytes(p)], { type: p.original.type || 'application/octet-stream' }), originalFileName(p));
  } catch (err) {
    console.error(err);
    alert(downloadError(err));
  } finally {
    button.disabled = false;
  }
}

async function downloadZip(key) {
  const docType = buyTab;
  const label = $('#orig-period').selectedOptions[0]?.textContent || key;
  const plan = downloadPlan(store.getState().purchases, key, docType);
  const withFile = plan.filter((x) => x.path);
  const say = (t) => {
    zipMsg = t;
    const el = $('#orig-zip-msg');
    if (el) el.textContent = t;
  };
  zipBusy = true;
  $('#orig-zip').disabled = true;
  try {
    const files = [];
    for (const [i, x] of withFile.entries()) {
      say(`原本を集めています（${i}/${withFile.length}件）…`);
      files.push({ name: x.path, data: await originalBytes(x.p) });
    }
    files.push({ name: '一覧.csv', data: new TextEncoder().encode(downloadCsv(plan)) });
    saveBlob(makeZip(files), `仕入の${docType}_${key.replace('/', '-')}.zip`);
    const none = plan.length - withFile.length;
    say(`${label}：${docType}の原本${withFile.length}件と一覧表をダウンロードしました${none ? `（原本のない書類${none}件は一覧表だけに載せています）` : ''}`);
  } catch (err) {
    console.error(err);
    say(downloadError(err));
  } finally {
    zipBusy = false;
    if ($('#orig-zip')) $('#orig-zip').disabled = false;
  }
}

$('#purchases').addEventListener('click', async (e) => {
  const a = e.target.closest('a[data-orig]');
  if (a && a.getAttribute('href') === '#') {
    e.preventDefault();
    return alert('原本を準備しています。少し待ってからもう一度押してください');
  }
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'orig-zip') return downloadZip($('#orig-period').value);
  if (b.closest('#buy-tax')) {
    buyTax = b.dataset.v;
    try {
      localStorage.setItem(TAX_PREF, buyTax);
    } catch {}
    return renderPurchases();
  }
  if (b.closest('#buy-type')) {
    if (zipBusy) return; // まとめてダウンロードの途中で、メッセージと種類が食い違わないように
    buyTab = b.dataset.v;
    zipMsg = '';
    return renderPurchases();
  }
  const p = store.getState().purchases.find((x) => x.id === b.closest('[data-buy]')?.dataset.buy);
  if (!p) return;
  try {
    if (b.dataset.use) {
      edits.set(p.id, { ...edits.get(p.id), [b.dataset.use]: USES[(USES.indexOf(b.dataset.now) + 1) % USES.length] });
      renderPurchases();
    } else if ('origDl' in b.dataset) await downloadOne(p, b);
    else if ('origAttach' in b.dataset) {
      attachTo = p.id;
      $('#purchase-original-file').click();
    } else if ('buyOk' in b.dataset) {
      const errors = checkPurchase(p);
      if (errors.length && !confirm(`${errors.join('\n')}\n\nこのまま保存しますか？（税抜合計 ${yen(p.net)} で数えます）`)) return;
      const lines = p.lines.map((l, i) => ({ ...l, use: useOf(p, l, i) }));
      await store.savePurchases([{ ...p, lines, status: '確定', autoSaved: false }]);
      edits.delete(p.id);
    } else if ('buyBack' in b.dataset) await store.savePurchases([{ ...p, status: '確認待ち', autoSaved: false }]);
    else if ('buyDel' in b.dataset) {
      if (confirm(`${p.supplier} ${p.date} の${p.docType}を削除しますか？${p.original?.path ? '（原本のファイルは残ります）' : ''}`)) await store.deletePurchase(p.id);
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
