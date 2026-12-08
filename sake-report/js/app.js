import { parseInvoicePdf } from './invoice-parser.js';
import * as store from './cloud-store.js';
import * as localStore from './local-store.js';
import * as account from './account.js';
import { configured, signInWithGoogle, watchAuth, logout } from './firebase.js';
import { GROUPS, LIQUOR_KINDS, categoryFor, guessProduct, isNonProductName, groupOf, groupOfLine, labelOf } from './master.js';
import { isTanomuCsv, parseTanomuCsv } from './csv-parser.js';
import { isTanomuProductCsv, parseTanomuProductCsv, planMasterUpdate, stockOf } from './product-csv.js';
import { aggregate, breakdown, classifyLine, fiscalYears, fiscalYearOf, officialReport, customerIdOf, invoiceTaxes, reconcile, REPORT_COLUMNS, UNCLASSIFIED } from './aggregate.js';
import { nameKey, cleanName } from './normalize.js';
import { $, esc, fmt, yen, readCsvText } from './dom.js';
import { isInfomartCsv, parseInfomartCsv, isInfomartProductCsv, parseInfomartProductCsv, planInfomartProducts } from './infomart.js';
import { isTanomuDeliveryCsv, parseTanomuDeliveryCsv } from './deliveries.js';
import { OTHER_STYLE, STYLES } from './style.js';
import { derived, today } from './derived.js';
import { renderMonth } from './view-month.js';
import { renderAnalysis } from './view-analysis.js';
import { renderPurchases } from './view-purchases.js';

let pending = []; // 取込前の請求書
let pendingDeliveries = []; // 取込前の納品書（速報）
const ui = { metric: 'bottles', mode: 'category', tax: loadPref('tax', 'excl'), basis: loadPref('basis', 'trade'), fy: null, drill: null, tableScroll: null, pageScroll: 0 };
const session = { user: null, storeId: null, member: null, stopMembers: null };

function fail(e) {
  console.error(e);
  alert('エラー: ' + (e?.message || e));
}

// ---------- 画面切り替え ----------
function showScreen(name) {
  document.body.className = `state-${name}`;
  if (name !== 'app') $('#page-title').textContent = '販売数量集計';
}

// ---------- 起動・ログイン ----------
if (!configured) {
  showScreen('config');
} else {
  watchAuth(async (user) => {
    session.user = user;
    stopStore();
    if (!user) return showScreen('login');
    showScreen('loading');
    try {
      const m = await account.loadMembership(user);
      if (!m) {
        $('#onboard-user').textContent = `${user.email} でログイン中`;
        $('#create-card').hidden = !(await account.canCreateStore(user));
        return showScreen('onboard');
      }
      await enterStore(m.storeId, m.member);
    } catch (e) {
      fail(e);
      showScreen('login');
    }
  });
}

$('#google-login').addEventListener('click', async () => {
  $('#login-error').textContent = '';
  try {
    await signInWithGoogle();
  } catch (e) {
    if (e.code !== 'auth/popup-closed-by-user') $('#login-error').textContent = 'ログインできませんでした：' + e.message;
  }
});
document.querySelectorAll('[data-logout]').forEach((b) =>
  b.addEventListener('click', async () => {
    if (confirm('ログアウトしますか？')) await logout();
  }),
);

$('#join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#join-error').textContent = '';
  const btn = e.submitter;
  btn.disabled = true;
  try {
    const sid = await account.joinWithCode(session.user, e.target.code.value);
    const m = await account.loadMembership(session.user);
    await enterStore(sid, m.member);
  } catch (err) {
    $('#join-error').textContent = err.code === 'permission-denied' ? '招待コードが無効です' : err.message;
  } finally {
    btn.disabled = false;
  }
});

$('#create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#create-error').textContent = '';
  const btn = e.submitter;
  btn.disabled = true;
  try {
    const sid = await account.createStore(session.user, e.target.name.value.trim());
    const m = await account.loadMembership(session.user);
    await enterStore(sid, m.member);
  } catch (err) {
    $('#create-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

async function enterStore(storeId, member) {
  session.storeId = storeId;
  session.member = member;
  store.start(storeId, session.user, scheduleRender);
  session.stopMembers = account.watchMembers(storeId, renderMembers);
  showScreen('app');
  showTab('month');
  // オーナーは初回に商品マスタの初期データを入れる（途中で止まった場合も再開）
  if (member.role === 'owner') maybeSeed();
}

function stopStore() {
  store.stop();
  session.stopMembers?.();
  session.stopMembers = null;
  session.storeId = null;
  session.member = null;
  pending = [];
  pendingDeliveries = [];
}

let seeding = false;
async function maybeSeed() {
  // 店舗情報の同期を待つ
  for (let i = 0; i < 50 && !store.getState().store; i++) await new Promise((r) => setTimeout(r, 100));
  const s = store.getState().store;
  if (seeding || !s || (s.seedVersion || 0) >= store.SEED_VERSION) return;
  seeding = true;
  const note = $('#sync-status');
  try {
    const seed = await account.loadSeed();
    await store.seedProducts(seed, (n, total) => {
      note.hidden = false;
      note.textContent = `商品マスタを準備中 ${n}/${total}`;
    });
  } catch (e) {
    fail(e);
  } finally {
    seeding = false;
    updateSyncStatus();
  }
}

function updateSyncStatus() {
  const note = $('#sync-status');
  if (seeding) return;
  note.hidden = navigator.onLine;
  note.textContent = 'オフライン（電波が戻ると自動で同期）';
}
addEventListener('online', updateSyncStatus);
addEventListener('offline', updateSyncStatus);

// ---------- タブ ----------
const TAB_TITLES = { month: '今月', analysis: '分析', tax: '酒税', import: '取込', admin: '管理' };
document.querySelectorAll('nav.tabs button').forEach((b) =>
  b.addEventListener('click', () => showTab(b.dataset.tab)),
);
function showTab(name, sub) {
  document.querySelectorAll('nav.tabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === name);
    if (b.dataset.tab === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${name}`));
  $('#page-title').textContent = TAB_TITLES[name];
  if (sub) showAdmin(sub);
  render();
  window.scrollTo(0, 0);
}
// 管理の中の切り替え（商品／取引先／設定）
function showAdmin(name) {
  $('#admin-seg').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === name));
  document.querySelectorAll('.sub').forEach((s) => s.classList.toggle('active', s.id === `tab-${name}`));
}
showAdmin('products');
$('#admin-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  showAdmin(b.dataset.v);
  render();
});
// 画面内の「〇〇へ」リンク。data-goto="タブ" または "admin:商品などの切り替え"
$('#screen-app').addEventListener('click', (e) => {
  const to = e.target.closest('[data-goto]')?.dataset.goto;
  if (!to) return;
  const [tab, sub] = to.split(':');
  if (sub === 'review') {
    setProductFilter('review');
    showTab(tab, 'products');
  } else if (tab === 'import') {
    showImport(sub || 'sell');
    showTab(tab);
  } else showTab(tab, sub);
});
// 取込の中の切り替え（売上／仕入）
function showImport(name) {
  $('#import-seg').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === name));
  $('#import-sell').hidden = name !== 'sell';
  $('#import-buy').hidden = name !== 'buy';
}
$('#import-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) showImport(b.dataset.v);
});

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  // requestAnimationFrame は画面が裏にあると止まるため、setTimeout でまとめて描画する
  setTimeout(() => {
    renderQueued = false;
    render();
  }, 0);
}

// ---------- 取込 ----------
$('#pdf-input').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  const add = (inv) => {
    pending = pending.filter((p) => p.invoiceNo !== inv.invoiceNo);
    pending.push(inv);
  };
  for (const f of files) {
    try {
      if (/\.csv$/i.test(f.name) || f.type === 'text/csv') {
        const text = await readCsvText(f);
        if (isTanomuDeliveryCsv(text)) {
          const list = parseTanomuDeliveryCsv(text);
          const nos = new Set(list.map((d) => d.deliveryNo));
          pendingDeliveries = [...pendingDeliveries.filter((d) => !nos.has(d.deliveryNo)), ...list];
          continue;
        }
        if (isInfomartCsv(text)) {
          parseInfomartCsv(text).forEach((inv) => add({ ...inv, fileName: f.name }));
          continue;
        }
        if (isTanomuProductCsv(text) || isInfomartProductCsv(text)) throw new Error('これは商品CSVです。「管理」の「商品」にある「商品マスタを商品CSVで更新」から取り込んでください');
        if (!isTanomuCsv(text)) throw new Error('タノムの請求CSV・納品書CSV、インフォマートの請求明細CSVのどれとしても読み取れませんでした');
        parseTanomuCsv(text).forEach((inv) => add({ ...inv, fileName: f.name }));
      } else {
        const inv = await parseInvoicePdf(await f.arrayBuffer());
        add({ ...inv, fileName: f.name, source: 'pdf' });
      }
    } catch (err) {
      pending.push({ error: `${f.name}: ${err.message}` });
    }
  }
  render();
});

function lineStatus(l) {
  const p = store.findProduct(l);
  if (!p && isNonProductName(l.name)) return '<span class="chip">送料・手数料</span>';
  if (!p) return `<button class="chip warn" data-register="${esc(l.id)}">未登録 → 登録</button>`;
  const cat = categoryFor(p);
  return cat ? `<span class="chip ok">${esc(cat)}</span>` : `<span class="chip">${esc(groupOf(p))}</span>`;
}

// 未登録の商品（同じ商品名は1つにまとめる。送料などは除く）
function unregisteredOf(lines) {
  const groups = new Map();
  for (const l of lines) {
    if (store.findProduct(l) || isNonProductName(l.name)) continue;
    const g = groups.get(l.key) || { line: l, count: 0, bottles: 0 };
    g.count++;
    g.bottles += Number(l.qty) || 0;
    groups.set(l.key, g);
  }
  return [...groups.values()].sort((a, b) => b.bottles - a.bottles);
}

// 未登録の商品を、規格（容量）と商品名からの推測でまとめて登録する
async function bulkRegister(groups, btn) {
  if (!confirm(`未登録の商品${groups.length}件を、規格（容量）と商品名から推測した区分でまとめて登録します。後から「管理」の「商品」で直せます。よろしいですか？`))
    return;
  btn.disabled = true;
  for (const [i, g] of groups.entries()) {
    btn.textContent = `登録中 ${i + 1}/${groups.length}`;
    const guess = guessProduct(g.line.rawName, g.line.specMl, g.line.taxRate);
    await store.upsertProduct({
      name: cleanName(g.line.rawName),
      code: g.line.code || '',
      volumeMl: guess.volumeMl,
      caseSize: guess.caseSize,
      kind: guess.kind,
      group: guess.group,
      keys: [g.line.key],
      source: 'auto',
      needsReview: true,
    });
  }
}

function renderPending() {
  const box = $('#import-results');
  const valid = pending.filter((p) => !p.error);
  const dupCount = valid.filter((p) => store.hasInvoice(p.invoiceNo)).length;
  const newCount = valid.length - dupCount;
  const unreg = unregisteredOf(valid.flatMap((p) => p.lines));
  const lineCount = valid.reduce((s, p) => s + p.lines.length, 0);
  const summary =
    valid.length > 1 || dupCount
      ? `<div class="card summary ${dupCount ? 'has-dup' : ''}">
          <p><b>${valid.length}件</b>（${lineCount}明細）を読み込みました：新規 <b>${newCount}件</b>${
            dupCount ? ` ／ <span class="warn-text">取込済み <b>${dupCount}件</b></span>` : ''
          }</p>
          ${dupCount ? '<p class="muted">取込済みの請求書は、そのままでは保存しません（二重計上の防止）。内容が変わった場合だけ「上書き保存」を押してください。</p>' : ''}
          ${
            unreg.length
              ? `<p class="muted">商品マスタにない商品が <b>${unreg.length}件</b> あります（終売品など）。<button class="btn small" data-bulk-register>規格から一括登録</button></p>`
              : ''
          }
          <div class="row end">
            <button class="btn" data-discard-all>すべて取り消し</button>
            ${newCount ? `<button class="btn primary" data-commit-new>新規${newCount}件をまとめて保存</button>` : ''}
          </div>
        </div>`
      : '';

  box.innerHTML =
    summary +
    pending
      .map((inv, idx) => {
        if (inv.error) return `<div class="card error">${esc(inv.error)}</div>`;
        const dup = store.hasInvoice(inv.invoiceNo);
        const prev = dup ? store.getState().invoices[inv.invoiceNo] : null;
        const unreg = inv.lines.filter((l) => !store.findProduct(l) && !isNonProductName(l.name)).length;
        return `
      <details class="card pending ${dup ? 'dup' : ''}" ${pending.length <= 2 ? 'open' : ''}>
        <summary>
          ${dup ? '<span class="dup-label">取込済み</span>' : '<span class="new-label">新規</span>'}
          ${inv.source === 'infomart' ? '<span class="chip">インフォマート</span> ' : ''}<b>${esc(inv.invoiceDate)}</b> ${esc(inv.customer)} 様
          <small class="muted">No.${esc(inv.invoiceNo)} ／ ${inv.lines.length}明細 ／ ¥${fmt(inv.total)}${unreg ? ` ／ 未登録${unreg}` : ''}</small>
        </summary>
        ${(inv.warnings || []).map((w) => `<p class="reconcile ng">⚠ ${esc(w)}</p>`).join('')}
        ${inv.totalFrom === 'calc' ? '<p class="muted">請求額（税込）はアプリで計算しています。インフォマートの請求書の金額と同じか確認してください。</p>' : ''}
        <p class="muted">
          ${inv.sumOk === false ? '<b class="warn-text">明細の合計が小計と一致しません。読み取り結果を確認してください。</b><br>' : ''}
          ${
            dup
              ? `<b class="warn-text">この請求書は ${esc(new Date(prev.importedAt).toLocaleString('ja-JP'))} に${
                  prev.importedByName ? esc(prev.importedByName) + 'さんが' : ''
                }取込済みです。</b>`
              : ''
          }
        </p>
        <ul class="lines">
          ${inv.lines
            .map(
              (l) => `<li>
              <div class="ln-name">${esc(l.name)}</div>
              <div class="ln-meta"><span>${esc(l.date)}</span><span>${l.qty}${esc(l.unit)}</span><span>¥${fmt(l.amount)}</span>${lineStatus(l)}</div>
            </li>`,
            )
            .join('')}
        </ul>
        ${unreg ? `<p class="muted">未登録の商品が${unreg}件あります。登録しなくても保存できます（後から登録すれば集計に反映されます）。</p>` : ''}
        <div class="row end">
          <button class="btn" data-discard="${idx}">取り消し</button>
          ${
            dup
              ? `<button class="btn danger" data-commit="${idx}">上書き保存</button>`
              : `<button class="btn primary" data-commit="${idx}">保存する</button>`
          }
        </div>
      </details>`;
      })
      .join('');
}

$('#import-results').addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  try {
    if (t.dataset.commit) {
      const inv = pending[Number(t.dataset.commit)];
      if (store.hasInvoice(inv.invoiceNo) && !confirm(`請求書 ${inv.invoiceNo} は取込済みです。上書きしますか？`)) return;
      t.disabled = true;
      await store.saveInvoice(inv);
      pending = pending.filter((p) => p !== inv);
      render();
    } else if ('commitNew' in t.dataset) {
      t.disabled = true;
      const fresh = pending.filter((p) => !p.error && !store.hasInvoice(p.invoiceNo));
      for (const [i, p] of fresh.entries()) {
        t.textContent = `保存中 ${i + 1}/${fresh.length}`;
        await store.saveInvoice(p);
      }
      pending = pending.filter((p) => !fresh.includes(p));
      render();
    } else if ('bulkRegister' in t.dataset) {
      await bulkRegister(unregisteredOf(pending.filter((p) => !p.error).flatMap((p) => p.lines)), t);
      render();
    } else if ('discardAll' in t.dataset) {
      pending = [];
      render();
    } else if (t.dataset.discard) {
      pending.splice(Number(t.dataset.discard), 1);
      render();
    } else if (t.dataset.register) {
      const line = pending.flatMap((p) => p.lines || []).find((l) => l.id === t.dataset.register);
      if (line) openProductDialog({ fromLine: line });
    }
  } catch (err) {
    t.disabled = false;
    fail(err);
  }
});

// 納品書（速報）の取込と、請求との照合
function renderDeliveries() {
  const { deliveries } = store.getState();
  const have = new Set(deliveries.map((d) => d.deliveryNo));
  const again = pendingDeliveries.filter((d) => have.has(d.deliveryNo)).length;
  const dates = pendingDeliveries.map((d) => d.date).sort();
  $('#delivery-results').innerHTML = pendingDeliveries.length
    ? `<div class="card summary"><p>納品書 <b>${pendingDeliveries.length}件</b>（${esc(dates[0])}〜${esc(dates.at(-1))}、${fmt(
        pendingDeliveries.reduce((s, d) => s + d.lines.length, 0),
      )}明細）を読み込みました${again ? `：うち${again}件は取込済み（新しい内容で置き換えます）` : ''}</p>
      <div class="row end"><button class="btn" data-dl-cancel>取り消し</button><button class="btn primary" data-dl-save>保存する</button></div></div>`
    : '';
  if (!deliveries.length) {
    $('#delivery-match').innerHTML = '';
    return;
  }
  const { match: m } = derived();
  const diff = m.onlyDelivery.length + m.onlyInvoice.length;
  const open = $('#delivery-diff')?.open;
  const row = (l, customer, del) => `<li><div>${esc(customer)} <small class="muted">${esc(l.date)}</small><br>${esc(l.name)} ×${l.qty}${esc(l.unit || '')} ${yen(l.amount)}</div>${
    del ? `<button class="btn small" data-dl-del="${esc(l.deliveryNo)}">納品書を削除</button>` : ''
  }</li>`;
  $('#delivery-match').innerHTML = `<div class="card"><h2>納品書（速報）と請求の照合</h2>
    <p class="reconcile ${diff ? 'ng' : 'ok'}">${diff ? `⚠ 合わない明細が${diff}件あります` : '✓ 請求が済んだ分はすべて一致しています'}（一致 ${fmt(m.matched) || 0}件、請求待ちの速報 ${fmt(m.provisional.length) || 0}件）</p>
    ${
      diff
        ? `<details id="delivery-diff" ${open ? 'open' : ''}><summary>合わない明細を見る</summary>
      ${m.onlyDelivery.length ? `<h3 class="sec">納品書にあって請求にない <small>${m.onlyDelivery.length}件・売上には数えていません</small></h3><ul class="simple">${m.onlyDelivery.map((l) => row(l, l.customer, true)).join('')}</ul>` : ''}
      ${m.onlyInvoice.length ? `<h3 class="sec">請求にあって納品書にない <small>${m.onlyInvoice.length}件・売上に数えています</small></h3><ul class="simple">${m.onlyInvoice.map((l) => row(l, store.getState().invoices[l.invoiceNo]?.customer)).join('')}</ul>` : ''}
    </details>`
        : ''
    }</div>`;
}
$('#import-sell').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if ('dlCancel' in b.dataset) pendingDeliveries = [];
    else if ('dlSave' in b.dataset) {
      b.disabled = true;
      await store.saveDeliveries(pendingDeliveries);
      pendingDeliveries = [];
    } else if (b.dataset.dlDel) {
      if (!confirm(`納品書 ${b.dataset.dlDel} の取込を削除しますか？（タノムの納品書は消えません）`)) return;
      await store.deleteDelivery(b.dataset.dlDel);
    } else return;
    render();
  } catch (err) {
    b.disabled = false;
    fail(err);
  }
});

const openMonths = new Set();
const openInvoices = new Set();
function renderInvoiceList() {
  // 取り込んだ全期間の照合結果
  const { invoices, lines } = store.getState();
  const years = new Set(fiscalYears(lines, 'invoice', invoices));
  for (const i of Object.values(invoices)) if (i.invoiceDate) years.add(fiscalYearOf(i.invoiceDate));
  $('#import-reconcile').innerHTML = reconcileNote([...years].sort((a, b) => a - b));
  const invs = Object.values(store.getState().invoices).sort(
    (a, b) => (b.invoiceDate || '').localeCompare(a.invoiceDate || '') || b.invoiceNo.localeCompare(a.invoiceNo),
  );
  if (!invs.length) {
    $('#invoice-list').innerHTML = store.getState().ready.invoices
      ? '<p class="muted">まだありません</p>'
      : '<p class="muted">読み込み中…</p>';
    return;
  }
  const byMonth = new Map();
  for (const i of invs) {
    const m = (i.invoiceDate || '不明').slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(i);
  }
  if (!openMonths.size) openMonths.add([...byMonth.keys()][0]); // 最新月だけ開く
  $('#invoice-list').innerHTML = [...byMonth.entries()]
    .map(([m, list]) => {
      const [y, mm] = m.split('/');
      const label = mm ? `${y}年${Number(mm)}月` : m;
      const total = list.reduce((s, i) => s + (i.total || 0), 0);
      return `<details class="month" data-month="${esc(m)}" ${openMonths.has(m) ? 'open' : ''}>
        <summary><span class="m-label">${label}</span><span class="m-meta">${list.length}件 ／ ¥${fmt(total)}</span></summary>
        <div class="inv-list">${list
          .map(
            (i) => `<details class="inv" data-inv="${esc(i.invoiceNo)}" ${openInvoices.has(i.invoiceNo) ? 'open' : ''}>
            <summary><div class="inv-head"><b>${esc((i.invoiceDate || '').slice(5))}</b> ${esc(i.customer)} 様<br><small class="muted">No.${esc(
              i.invoiceNo,
            )} ／ ${i.lineCount ?? ''}明細 ／ ¥${fmt(i.total)}（税込）${i.importedByName ? ` ／ ${esc(i.importedByName)}` : ''}</small></div></summary>
            <div class="inv-body">${openInvoices.has(i.invoiceNo) ? invoiceBody(i) : ''}</div>
          </details>`,
          )
          .join('')}</div>
      </details>`;
    })
    .join('');
}

// 請求書1件の明細（開いたときだけ描画）
function invoiceBody(inv) {
  const lines = store
    .getState()
    .lines.filter((l) => l.invoiceNo === inv.invoiceNo)
    .sort((a, b) => (a.lineNo || 0) - (b.lineNo || 0));
  const subtotal = lines.reduce((s, l) => s + (l.amount || 0), 0);
  const taxes = invoiceTaxes(lines);
  const items = lines
    .map((l) => {
      const c = classifyLine(l, 'category');
      const p = c?.product;
      let tag;
      const op = c ? null : store.findProduct(l);
      if (!c && op) tag = `<button class="chip" data-inv-edit="${esc(op.id)}">${esc(groupOf(op))}</button>`;
      else if (!c) tag = `<span class="chip">${esc(groupOfLine(l, null))}</span>`;
      else if (!p) tag = `<button class="chip warn" data-inv-register="${esc(l.id)}">未登録 → 登録</button>`;
      else tag = `<button class="chip ok" data-inv-edit="${esc(p.id)}">${esc(c.rowName)}</button>`;
      const conv = c && /ケース/.test(l.unit || '') && c.bottles !== l.qty ? `（${fmt(c.bottles)}本）` : '';
      return `<li>
        <div class="ln-name">${esc(l.name)}</div>
        <div class="ln-meta"><span>${esc((l.date || '').slice(5))}</span><span>${l.qty}${esc(l.unit || '')}${conv}</span><span>¥${
          fmt(l.amount) || 0
        }</span>${l.taxRate === 8 ? '<span>8%</span>' : ''}${tag}</div>
      </li>`;
    })
    .join('');
  return `
    <ul class="lines">${items}</ul>
    <dl class="inv-sum">
      <dt>小計（税抜）</dt><dd>¥${fmt(subtotal) || 0}</dd>
      ${taxes.map(([r, t]) => `<dt>消費税（${r}%）</dt><dd>¥${fmt(t) || 0}</dd>`).join('')}
      <dt class="grand">請求額（税込）</dt><dd class="grand">¥${fmt(inv.total) || 0}</dd>
    </dl>
    <div class="row end"><button class="btn small danger" data-del-invoice="${esc(inv.invoiceNo)}">この請求書の取込を削除</button></div>`;
}

$('#invoice-list').addEventListener(
  'toggle',
  (e) => {
    const el = e.target;
    const no = el.dataset?.inv;
    if (no) {
      if (el.open) {
        openInvoices.add(no);
        const inv = store.getState().invoices[no];
        if (inv) el.querySelector('.inv-body').innerHTML = invoiceBody(inv);
      } else openInvoices.delete(no);
      return;
    }
    const m = el.dataset?.month;
    if (!m) return;
    if (el.open) openMonths.add(m);
    else openMonths.delete(m);
  },
  true,
);
$('#invoice-list').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const no = b.dataset.delInvoice;
  if (no && confirm(`請求書 ${no} の取込を取り消しますか？（店舗の全員から見えなくなります）`)) {
    openInvoices.delete(no);
    store.deleteInvoice(no).catch(fail);
  } else if (b.dataset.invEdit) {
    openProductDialog({ product: store.getState().products.find((p) => p.id === b.dataset.invEdit) });
  } else if (b.dataset.invRegister) {
    const line = store.getState().lines.find((l) => l.id === b.dataset.invRegister);
    if (line) openProductDialog({ fromLine: line });
  }
});

// ---------- 分析（月別の集計） ----------
$('#metric-seg').addEventListener('click', (e) => setSeg(e, 'metric'));
$('#mode-seg').addEventListener('click', (e) => setSeg(e, 'mode'));
$('#tax-seg').addEventListener('click', (e) => setSeg(e, 'tax'));
$('#basis-seg').addEventListener('click', (e) => setSeg(e, 'basis'));
function loadPref(k, def) {
  try {
    return localStorage.getItem(`cadelk.pref.${k}`) || def;
  } catch {
    return def;
  }
}
function savePref(k, v) {
  try {
    localStorage.setItem(`cadelk.pref.${k}`, v);
  } catch {}
}
const taxLabel = () => (ui.tax === 'incl' ? '税込' : '税抜');
function setSeg(e, key) {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  ui[key] = b.dataset.v;
  if (key === 'mode') ui.drill = null; // 行の意味が変わるので内訳を閉じる
  if (key === 'tax' || key === 'basis') savePref(key, ui[key]);
  if (key === 'basis') ui.drill = null;
  b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  renderReport();
}
// 年度の選択は「分析」と「酒税」で共通
document.querySelectorAll('.fy-select').forEach((s) =>
  s.addEventListener('change', (e) => {
    ui.fy = Number(e.target.value);
    ui.drill = null;
    render();
  }),
);

function currentFy() {
  const now = new Date();
  return fiscalYearOf(`${now.getFullYear()}/${now.getMonth() + 1}/1`);
}

const reportOpts = () => ({ mode: ui.mode, tax: ui.tax, basis: ui.basis, invoices: store.getState().invoices });
const rowHead = () => ({ kind: '品目', group: '種類' })[ui.mode] || '区分';

function renderFySelect() {
  const lines = store.getState().lines;
  const years = [...new Set([currentFy(), ...fiscalYears(lines, ui.basis, store.getState().invoices), ...fiscalYears(lines)])].sort(
    (a, b) => b - a,
  );
  if (ui.fy == null) ui.fy = years[0];
  const html = years
    .map((y) => `<option value="${y}" ${y === ui.fy ? 'selected' : ''}>${y}年度（${y}/4〜${y + 1}/3）</option>`)
    .join('');
  document.querySelectorAll('.fy-select').forEach((s) => (s.innerHTML = html));
}

function renderReport() {
  if (!ui.drill) renderAnalysis();
  $('#analysis').hidden = !!ui.drill;
  const lines = store.getState().lines;
  renderFySelect();

  for (const [id, key] of [['#tax-seg', 'tax'], ['#basis-seg', 'basis'], ['#metric-seg', 'metric'], ['#mode-seg', 'mode']])
    $(id).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === ui[key]));
  // 使えない切り替えは消さずに薄く表示する（配置が動かないように）
  const taxOff = ui.metric !== 'sales';
  $('#tax-seg').classList.toggle('disabled', taxOff);
  $('#tax-seg').querySelectorAll('button').forEach((x) => (x.disabled = taxOff));
  $('#ctl-why').textContent = taxOff ? '税は「売上」のときだけ選べます' : '';
  const agg = aggregate(lines, ui.fy, reportOpts());
  const digits = ui.metric === 'liters' ? 2 : 0;
  const val = (t) => fmt(t[ui.metric], digits);
  const mLabel = (m) => {
    const [y, mm] = m.split('/');
    return `${y.slice(2)}/${Number(mm)}`;
  };

  if (ui.drill) return renderDrill(lines, mLabel);

  // 数字・見出しをタップすると内訳へ（0の欄は対象外）
  const cell = (t, row, month, cls = '') => {
    const v = val(t);
    if (!v) return `<td class="${cls}"></td>`;
    return `<td class="${cls}"><button class="cell" data-drill-row="${esc(row || '')}" data-drill-month="${esc(month || '')}">${v}</button></td>`;
  };
  $('#report').innerHTML = `
    ${reconcileNote([ui.fy])}
    <div class="table-wrap">
      <table class="report">
        <thead><tr><th class="sticky">${rowHead()}</th>${agg.months
          .map((m) =>
            agg.monthTotals[m].count
              ? `<th><button class="cell head" data-drill-row="" data-drill-month="${m}">${mLabel(m)}</button></th>`
              : `<th>${mLabel(m)}</th>`,
          )
          .join('')}<th>合計</th></tr></thead>
        <tbody>
          ${agg.rows
            .map(
              (r) =>
                `<tr class="${r.name === UNCLASSIFIED ? 'unclassified' : ''}"><th class="sticky">${
                  r.total.count
                    ? `<button class="cell head" data-drill-row="${esc(r.name)}" data-drill-month="">${esc(r.name)}</button>`
                    : esc(r.name)
                }</th>${agg.months.map((m) => cell(r.months[m], r.name, m)).join('')}${cell(r.total, r.name, '', 'sum')}</tr>`,
            )
            .join('')}
        </tbody>
        <tfoot><tr><th class="sticky">合計</th>${agg.months
          .map((m) => cell(agg.monthTotals[m], '', m))
          .join('')}${cell(agg.total, '', '', 'sum')}</tr></tfoot>
      </table>
    </div>
    <p class="muted small-note">${ui.basis === 'invoice' ? '月は請求日で分けています。' : '月は取引日（納品日）で分けています。'}数字や見出しをタップすると内訳を確認できます。売上は明細金額の合計で、「税込」は請求書と同じく請求書ごと・税率ごとに切り捨てた消費税を明細に配って計算します。${
      ui.mode === 'group'
        ? '「種類」の表はすべての明細（送料を含む）を集計するので、請求日・税込で見ると「取込」の請求額と1円単位で一致します。'
        : '食品・その他の商品・送料は、この表には入りません（「種類」の表で見られます）。'
    }${
      agg.rows.some((r) => r.name === UNCLASSIFIED && r.total.count)
        ? '「未登録の商品」は登録すると区分に振り分けられます。'
        : ''
    }</p>`;

  // スマホでは最新のデータがある月が見えるように横スクロール（内訳から戻ったときは元の位置）
  const wrap = $('#report .table-wrap');
  if (ui.tableScroll != null) {
    wrap.scrollLeft = ui.tableScroll;
    ui.tableScroll = null;
    return;
  }
  const lastIdx = agg.months.findLastIndex((m) => agg.monthTotals[m].count);
  const th = wrap.querySelectorAll('thead th')[lastIdx + 1];
  if (th && lastIdx > 2) wrap.scrollLeft = th.offsetLeft - wrap.clientWidth / 2;
}

// 照合：請求書の請求額と、明細から計算した税込の合計が全月で一致しているか（ずれていれば月と差額を出す）
function reconcileNote(years) {
  const { invoices, lines } = store.getState();
  const r = { invoiceCount: 0, diffs: [] };
  for (const y of years) {
    const x = reconcile(lines, y, invoices);
    r.invoiceCount += x.invoiceCount;
    r.diffs.push(...x.diffs);
  }
  if (!r.invoiceCount) return '';
  if (!r.diffs.length)
    return `<p class="reconcile ok">✓ 請求書${fmt(r.invoiceCount)}件の請求額と、明細の合計（税込）が全ての月で一致しています</p>`;
  return `<p class="reconcile ng">⚠ 請求額と明細の合計（税込）が合わない月があります：${r.diffs
    .map((d) => `${esc(d.month)}（差 ${d.lines - d.invoices > 0 ? '+' : ''}${fmt(d.lines - d.invoices)}円）`)
    .join('、')}。「取込」でその月の請求書を確認してください。</p>`;
}

// ---------- 内訳 ----------
function renderDrill(lines, mLabel) {
  const d = ui.drill;
  const b = breakdown(lines, ui.fy, d, reportOpts());
  const invoices = store.getState().invoices;
  const sumText = (t) => `${fmt(t.bottles) || 0}本 ／ ${fmt(t.liters, 2) || '0.00'}L ／ ¥${fmt(t.sales) || 0}（${taxLabel()}）`;
  const where = [
    d.row || `すべての${rowHead()}`,
    (d.month ? `${d.month.slice(0, 4)}年${Number(d.month.slice(5))}月` : `${ui.fy}年度（${ui.fy}/4〜${ui.fy + 1}/3）`) +
      (ui.basis === 'invoice' ? '（請求日）' : ''),
  ];
  const unitText = (it) => {
    const l = it.line;
    if (/ケース/.test(l.unit || '') && it.bottles !== l.qty) return `${l.qty}ケース×${it.bottles / l.qty}本`;
    return `${l.qty}${esc(l.unit || '')}`;
  };
  $('#report').innerHTML = `
    <div class="card drill-head">
      <button class="btn small" data-drill-back>‹ 集計表に戻る</button>
      <h2>${esc(where[0])} <small>${esc(where[1])}</small></h2>
      <p class="drill-total">${sumText(b.total)}</p>
      <p class="muted">${b.groups.length}商品 ／ ${b.groups.reduce((s, g) => s + g.items.length, 0)}明細。商品をタップすると明細が開きます。</p>
    </div>
    ${b.groups
      .map((g) => {
        const isUnreg = !g.product;
        return `<details class="card drill-group ${isUnreg ? 'unreg' : ''}">
        <summary>
          <div class="dg-name">${isUnreg ? '<span class="chip warn">未登録</span> ' : ''}${
            g.product?.needsReview ? '<span class="chip warn">要確認</span> ' : ''
          }${esc(g.name)}</div>
          <div class="dg-meta">${!d.row ? `<span class="chip ok">${esc(g.rowName)}</span>` : ''}<span>${
            g.product ? `${g.product.volumeMl}ml・${esc(labelOf(g.product))}` : g.sampleLine.specMl ? `${g.sampleLine.specMl}ml（規格）` : ''
          }</span><b>${sumText(g)}</b></div>
        </summary>
        <div class="table-wrap inner">
          <table class="lines-table">
            <thead><tr><th>取引日</th><th>取引先</th><th>請求番号</th><th>数量</th><th>本数</th><th>金額(${taxLabel()})</th></tr></thead>
            <tbody>${g.items
              .map(
                (it) => `<tr><td>${esc(it.line.date.slice(5))}</td><td class="cust">${esc(
                  invoices[it.line.invoiceNo]?.customer || '',
                )}</td><td>${esc(it.line.invoiceNo)}</td><td>${unitText(it)}</td><td>${fmt(it.bottles)}</td><td>¥${fmt(
                  it.sales,
                )}</td></tr>`,
              )
              .join('')}</tbody>
          </table>
        </div>
        <div class="row end">${
          isUnreg && isNonProductName(g.name)
            ? ''
            : isUnreg
            ? `<button class="btn small primary" data-drill-register="${esc(g.key)}">商品を登録</button>`
            : `<button class="btn small" data-drill-edit="${esc(g.product.id)}">商品を編集</button>`
        }</div>
      </details>`;
      })
      .join('')}
    ${b.groups.length ? '' : '<p class="muted">該当する明細はありません</p>'}`;
}

$('#report').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if ('drillRow' in b.dataset) {
    ui.tableScroll = $('#report .table-wrap')?.scrollLeft ?? null;
    ui.pageScroll = window.scrollY;
    ui.drill = { row: b.dataset.drillRow || null, month: b.dataset.drillMonth || null };
    renderReport();
    window.scrollTo(0, 0);
  } else if ('drillBack' in b.dataset) {
    ui.drill = null;
    renderReport();
    window.scrollTo(0, ui.pageScroll || 0);
  } else if (b.dataset.drillEdit) {
    openProductDialog({ product: store.getState().products.find((p) => p.id === b.dataset.drillEdit) });
  } else if (b.dataset.drillRegister) {
    const key = b.dataset.drillRegister.slice(2);
    const line = store.getState().lines.find((l) => l.key === key);
    if (line) openProductDialog({ fromLine: line });
  }
});

$('#csv-btn').addEventListener('click', () => {
  const agg = aggregate(store.getState().lines, ui.fy, reportOpts());
  const label = { bottles: '本数', liters: 'リットル', sales: `売上(${taxLabel()})` }[ui.metric];
  const rows = [[`${ui.fy}年度 ${label}`, ...agg.months, '合計']];
  const v = (t) => (ui.metric === 'liters' ? t[ui.metric].toFixed(2) : Math.round(t[ui.metric]));
  for (const r of agg.rows) rows.push([r.name, ...agg.months.map((m) => v(r.months[m])), v(r.total)]);
  rows.push(['合計', ...agg.months.map((m) => v(agg.monthTotals[m])), v(agg.total)]);
  const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const modeLabel = { category: '容量区分', kind: '酒類品目', group: '種類' }[ui.mode];
  download(`販売数量_${ui.fy}年度_${modeLabel}_${label}${ui.basis === 'invoice' ? '_請求日' : ''}.csv`, csv, 'text/csv');
});

// ---------- 酒税（酒類の販売数量等報告書の形） ----------
function renderOfficial(lines) {
  const s = store.getState();
  const rep = officialReport(lines, ui.fy, s.invoices, customerTypes());
  const nonRetail = Object.values(customerTypes()).filter((t) => t !== '小売').length;
  const n = (v) => (v ? v.toLocaleString('ja-JP') : '');
  // この年度に売れたお酒のうち、容量がない商品・要確認の商品
  const sold = new Set(
    lines.filter((l) => fiscalYearOf(l.date) === ui.fy).map((l) => store.findProduct(l)).filter((p) => p && groupOf(p) === '酒類'),
  );
  const noVolume = [...sold].filter((p) => !Number(p.volumeMl)).length;
  const review = [...sold].filter((p) => p.needsReview).length;
  const check = (label, count, unit, goto) =>
    `<li><span>${label}</span>${
      count ? `<button class="link todo" data-goto="${goto}">${fmt(count)}${unit} ›</button>` : `<span class="ok-text">0${unit}</span>`
    }</li>`;
  $('#official').innerHTML = `
    <div class="card">
      <h2>この年度のチェック</h2>
      <ul class="checks">
        ${check('未登録の商品の明細（表に入っていません）', rep.pending.unregistered, '件', 'admin:products')}
        ${check('容量が未設定のお酒', noVolume, '商品', 'admin:products')}
        ${check('区分が要確認のお酒', review, '商品', 'admin:review')}
        <li><span>取引先の区分</span><button class="link" data-goto="admin:customers">${
          nonRetail ? `${nonRetail}件が小売以外` : 'すべて小売'
        } ›</button></li>
        <li><span>3月末在庫</span><span class="muted">在庫管理ができるまで空欄</span></li>
      </ul>
    </div>
    <h3>酒類の販売数量等報告書 <small>${ui.fy}年4月1日〜${ui.fy + 1}年3月31日</small></h3>
    <div class="table-wrap">
      <table class="report official">
        <thead>
          <tr><th class="sticky" rowspan="2">区分（L）</th><th colspan="2">卸売販売数量</th><th rowspan="2">小売<br>販売数量</th><th rowspan="2">3月末<br>在庫数量</th></tr>
          <tr><th>対卸売業者</th><th>対小売業者</th></tr>
        </thead>
        <tbody>${rep.rows
          .map(
            (r, i) =>
              `<tr><th class="sticky">${'①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯'[i]} ${esc(r.name)}</th>${REPORT_COLUMNS.map(
                (c) => `<td>${n(r.values[c])}</td>`,
              ).join('')}<td class="muted">—</td></tr>`,
          )
          .join('')}</tbody>
        <tfoot><tr><th class="sticky">合計（①〜⑯の計）</th>${REPORT_COLUMNS.map((c) => `<td>${n(rep.total[c])}</td>`).join(
          '',
        )}<td class="muted">—</td></tr></tfoot>
      </table>
    </div>
    <p class="muted small-note">国税庁の様式と同じ品目・欄で、販売数量をリットルで出します（1リットル未満は四捨五入）。月は取引日で数えます。飲食店への販売は「小売」に入ります。他の酒販店への販売は、「管理」の「取引先」で「対小売業者」などにしてください。品目ごとの内訳は、「分析」で「酒類品目」「リットル」「取引日」を選ぶと確認できます（こちらは小数第2位まで）。</p>
    <div class="row"><button class="btn" id="official-csv">報告書の形でCSVを保存</button></div>`;
}
$('#official').addEventListener('click', (e) => {
  if (e.target.closest('#official-csv')) downloadOfficial();
});

function downloadOfficial() {
  const s = store.getState();
  const rep = officialReport(s.lines, ui.fy, s.invoices, customerTypes());
  const rows = [[`${ui.fy}年度 酒類の販売数量等報告書（L）`, '卸売 対卸売業者', '卸売 対小売業者', '小売', '3月末在庫']];
  for (const r of rep.rows) rows.push([r.name, ...REPORT_COLUMNS.map((c) => r.values[c]), '']);
  rows.push(['合計', ...REPORT_COLUMNS.map((c) => rep.total[c]), '']);
  const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  download(`酒類の販売数量等報告書_${ui.fy}年度.csv`, csv, 'text/csv');
}

// 取引先ごとの区分（未設定は小売）
const customerTypes = () => Object.fromEntries(Object.entries(store.getState().customers).map(([id, c]) => [id, c.type]));

// ---------- 商品 ----------
const unregisteredGroups = () => unregisteredOf(store.getState().lines);

function filteredProducts() {
  const raw = ($('#product-search').value || '').trim();
  const q = nameKey(raw);
  return store
    .getState()
    .products.filter((p) => productView.filter !== 'review' || p.needsReview)
    .filter((p) => !productView.kind || labelOf(p) === productView.kind)
    .filter((p) => !q || (p.keys || []).some((k) => k.includes(q)) || nameKey(p.name).includes(q) || p.code === raw)
    .sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}

function renderProducts() {
  const groups = store.getState().ready.products ? unregisteredGroups() : [];
  document.querySelectorAll('.unreg-badge').forEach((badge) => {
    badge.hidden = !groups.length;
    badge.textContent = groups.length;
  });

  $('#unregistered').innerHTML = groups.length
    ? `<div class="card attention">
        <h2>未登録の商品 <small>${groups.length}件</small></h2>
        <p class="muted">容量と品目を登録すると、集計に反映されます。</p>
        <button class="btn small" data-bulk-register-all>規格から一括登録</button>
        <ul class="simple">${groups
          .map(
            (g) => `<li><div>${esc(g.line.name)}<br><small class="muted">${g.count}明細 ／ ${g.bottles}${esc(g.line.unit)}</small></div>
            <button class="btn small primary" data-reg-key="${esc(g.line.key)}">登録</button></li>`,
          )
          .join('')}</ul></div>`
    : '';

  const raw = ($('#product-search').value || '').trim();
  const q = nameKey(raw);
  const all = store.getState().products;
  const reviewCount = all.filter((p) => p.needsReview).length;
  $('#review-count').textContent = reviewCount ? reviewCount : '';
  const products = filteredProducts();
  const filtered = q || productView.filter !== 'all' || productView.kind;
  $('#product-count').textContent = filtered ? `${products.length}件該当 ／ 全${all.length}件` : `全${all.length}件`;

  // 100件ずつのページ送り
  const pages = Math.max(1, Math.ceil(products.length / PAGE_SIZE));
  productView.page = Math.min(productView.page, pages - 1);
  const from = productView.page * PAGE_SIZE;
  const pageItems = products.slice(from, from + PAGE_SIZE);
  const pager =
    pages > 1
      ? `<div class="pager">
          <button class="btn small" data-page="prev" ${productView.page === 0 ? 'disabled' : ''}>‹ 前へ</button>
          <span>${from + 1}〜${from + pageItems.length}件目 ／ ${products.length}件</span>
          <button class="btn small" data-page="next" ${productView.page >= pages - 1 ? 'disabled' : ''}>次へ ›</button>
        </div>`
      : '';
  $('#product-list').innerHTML = products.length
    ? `${
        productView.filter === 'review' ? `<button class="btn small" data-review-all="${products.length}">この${products.length}件をまとめて確認済みにする</button>` : ''
      }${pager}<ul class="simple">${pageItems
        .map(
          (p) => `<li><div>${p.needsReview ? '<span class="chip warn">要確認</span> ' : ''}${esc(p.name)}<br><small class="muted">${p.volumeMl}ml ／ ${esc(labelOf(p))}${p.style ? `（${esc(p.style)}）` : ''}${
            categoryFor(p) ? ` ／ ${esc(categoryFor(p))}` : ''
          }${p.caseSize ? ` ／ 入数${p.caseSize}` : ''}${p.code ? ` ／ ${esc(p.code)}` : ''}${
            p.unitPrice != null ? ` ／ 単価¥${fmt(p.unitPrice) || 0}/${esc(p.priceUnit || '本')}` : ''
          }</small></div>
          <button class="btn small" data-edit="${esc(p.id)}">編集</button></li>`,
        )
        .join('')}</ul>${pager}`
    : `<p class="muted">${store.getState().ready.products ? '該当する商品はありません' : '読み込み中…'}</p>`;
}

const PAGE_SIZE = 100;
const productView = { filter: 'all', kind: '', page: 0 };
$('#product-kind').innerHTML =
  '<option value="">すべての品目・種類</option><optgroup label="酒類の品目">' +
  LIQUOR_KINDS.map((k) => `<option>${k}</option>`).join('') +
  '</optgroup><optgroup label="酒類以外">' +
  GROUPS.slice(1).map((k) => `<option>${k}</option>`).join('') +
  '</optgroup>';
$('#product-search').addEventListener('input', () => {
  productView.page = 0;
  renderProducts();
});
$('#product-kind').addEventListener('change', (e) => {
  productView.kind = e.target.value;
  productView.page = 0;
  renderProducts();
});
$('#product-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  setProductFilter(b.dataset.v);
  renderProducts();
});
function setProductFilter(v) {
  productView.filter = v;
  productView.page = 0;
  $('#product-filter').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === v));
}
$('#product-list').addEventListener('click', (e) => {
  if (e.target.closest('[data-review-all]')) {
    const ids = filteredProducts().map((p) => p.id);
    if (confirm(`表示中の条件に合う${ids.length}件の容量・品目が正しいものとして、「要確認」を外しますか？`)) store.markReviewed(ids).catch(fail);
    return;
  }
  const dir = e.target.closest('[data-page]')?.dataset.page;
  if (!dir) return;
  productView.page += dir === 'next' ? 1 : -1;
  renderProducts();
  $('#product-list').closest('.card').scrollIntoView({ block: 'start' });
});
$('#add-product').addEventListener('click', () => openProductDialog({}));
$('#tab-products').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if ('bulkRegisterAll' in b.dataset) {
    bulkRegister(unregisteredGroups(), b).catch(fail);
  } else if (b.dataset.regKey) {
    const g = unregisteredGroups().find((x) => x.line.key === b.dataset.regKey);
    if (g) openProductDialog({ fromLine: g.line });
  } else if (b.dataset.edit) {
    openProductDialog({ product: store.getState().products.find((p) => p.id === b.dataset.edit) });
  }
});

// ---------- 商品ダイアログ ----------
const dlg = $('#product-dialog');
const form = $('#product-form');
form.group.innerHTML = GROUPS.map((k) => `<option>${k}</option>`).join('');
form.elements.style.innerHTML = '<option value="">未設定</option>' + STYLES.map((k) => `<option>${k}</option>`).join('') + `<option value="${OTHER_STYLE}">${OTHER_STYLE}（甘口など）</option>`;
form.kind.innerHTML = LIQUOR_KINDS.map((k) => `<option>${k}</option>`).join('');
const updateCategory = () => {
  const liquor = form.group.value === '酒類';
  $('#pd-kind').hidden = !liquor;
  $('#pd-style').hidden = !liquor;
  const cat = categoryFor({ group: form.group.value, kind: form.kind.value, volumeMl: form.volumeMl.value });
  $('#pd-category').textContent = cat || '入らない（売上の「種類」の表にだけ入ります）';
};
form.group.addEventListener('change', updateCategory);
form.kind.addEventListener('change', updateCategory);
form.volumeMl.addEventListener('input', updateCategory);

let dialogCtx = null;
function openProductDialog(ctx) {
  dialogCtx = ctx;
  const p = ctx.product;
  const l = ctx.fromLine;
  const g = guessProduct(l?.rawName || '', l?.specMl, l?.taxRate);
  $('#pd-title').textContent = p ? '商品を編集' : '商品を登録';
  form.name.value = p?.name ?? (l ? cleanName(l.rawName) : '');
  form.code.value = p?.code ?? l?.code ?? '';
  form.volumeMl.value = p?.volumeMl ?? g.volumeMl;
  form.caseSize.value = p?.caseSize ?? g.caseSize;
  form.group.value = p ? groupOf(p) : g.group;
  form.kind.value = (p ? labelOf(p) : g.kind) || '果実酒';
  if (!LIQUOR_KINDS.includes(form.kind.value)) form.kind.value = '果実酒';
  form.elements.style.value = p?.style || '';
  updateCategory();
  $('#pd-price').textContent =
    p?.unitPrice != null ? `タノム登録単価（参考）：¥${fmt(p.unitPrice) || 0}/${p.priceUnit || '本'}` : '';

  const others = store.getState().products;
  $('#pd-alias').innerHTML =
    l && others.length
      ? `<label>または既存の商品と同じものとして紐付け
          <select name="alias"><option value="">（紐付けない）</option>${[...others]
            .sort((a, b) => a.name.localeCompare(b.name, 'ja'))
            .map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`)
            .join('')}</select></label>`
      : p
        ? `<button type="button" class="btn small danger" id="pd-delete">この商品を削除</button>`
        : '';
  $('#pd-delete')?.addEventListener('click', () => {
    if (confirm('この商品を削除しますか？（取込済みの明細は「未登録」に戻ります）')) {
      store.deleteProduct(p.id).catch(fail);
      dlg.close('cancel');
    }
  });
  dlg.showModal();
}

dlg.addEventListener('close', () => {
  if (dlg.returnValue !== 'ok' || !dialogCtx) return;
  const { product, fromLine } = dialogCtx;
  const alias = form.alias?.value;
  dialogCtx = null;
  if (fromLine && alias) {
    store.addAlias(alias, fromLine.rawName).catch(fail);
    return;
  }
  const keys = new Set(product?.keys || []);
  if (fromLine) keys.add(fromLine.key);
  keys.add(nameKey(form.name.value));
  store
    .upsertProduct({
      id: product?.id,
      name: form.name.value.trim(),
      code: form.code.value.trim(),
      volumeMl: Number(form.volumeMl.value) || 750,
      caseSize: Number(form.caseSize.value) || null,
      group: form.group.value,
      kind: form.group.value === '酒類' ? form.kind.value : null,
      style: form.group.value === '酒類' ? form.elements.style.value || null : null,
      styleManual: !!product?.styleManual || form.elements.style.value !== (product?.style || ''),
      keys: [...keys],
      source: product?.source || 'manual',
      needsReview: false,
      manualEdit: true,
    })
    .catch(fail);
});

// ---------- 設定 ----------
let members = [];
function renderMembers(list) {
  if (list) members = list;
  const isOwner = session.member?.role === 'owner';
  const me = session.user?.uid;
  $('#member-list').innerHTML = members
    .sort((a, b) => (a.role === 'owner' ? -1 : 1) - (b.role === 'owner' ? -1 : 1))
    .map(
      (m) => `<li><div>${esc(m.displayName || m.email)}${m.uid === me ? '（自分）' : ''}<br><small class="muted">${esc(
        m.email,
      )} ／ ${m.role === 'owner' ? 'オーナー' : 'スタッフ'}</small></div>
      ${isOwner && m.uid !== me ? `<button class="btn small danger" data-remove-member="${esc(m.uid)}">外す</button>` : ''}</li>`,
    )
    .join('');
}

async function renderInvites() {
  const area = $('#invite-area');
  if (session.member?.role !== 'owner') {
    area.innerHTML = '<p class="muted">メンバーの招待はオーナーが行います。</p>';
    return;
  }
  let invites = [];
  try {
    invites = (await account.listInvites(session.storeId)).filter(
      (i) => !i.usedBy && i.expiresAt?.toMillis() > Date.now(),
    );
  } catch (e) {
    console.warn(e);
  }
  area.innerHTML = `
    <p class="muted">スタッフを招待するには、招待コードを発行して本人に伝えてください。本人がGoogleでログインしてコードを入力すると参加できます（1回限り・7日間有効）。</p>
    ${invites
      .map(
        (i) => `<div class="invite"><code>${esc(i.code.slice(0, 4))}-${esc(i.code.slice(4))}</code>
        <small class="muted">${esc(i.expiresAt.toDate().toLocaleDateString('ja-JP'))}まで</small>
        <button class="btn small" data-copy-invite="${esc(i.code)}">コピー</button>
        <button class="btn small" data-delete-invite="${esc(i.code)}">取消</button></div>`,
      )
      .join('')}
    <button class="btn primary" id="new-invite">招待コードを発行</button>`;
}

$('#tab-settings').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.id === 'new-invite') {
      b.disabled = true;
      await account.createInvite(session.user, session.storeId);
      await renderInvites();
    } else if (b.dataset.copyInvite) {
      const c = b.dataset.copyInvite;
      const text = `Ca' del K 販売数量集計への招待コード：${c.slice(0, 4)}-${c.slice(4)}\n${location.origin}${location.pathname}`;
      if (navigator.share) await navigator.share({ text }).catch(() => {});
      else await navigator.clipboard.writeText(text);
    } else if (b.dataset.deleteInvite) {
      await account.deleteInvite(b.dataset.deleteInvite);
      await renderInvites();
    } else if (b.dataset.removeMember) {
      if (confirm('このメンバーを店舗から外しますか？')) await account.removeMember(session.storeId, b.dataset.removeMember);
    }
  } catch (err) {
    b.disabled = false;
    fail(err);
  }
});

function renderSettings() {
  const u = session.user;
  if (!u) return;
  $('#account-info').innerHTML = `${esc(u.displayName || '')}<br><small class="muted">${esc(u.email)} ／ ${
    session.member?.role === 'owner' ? 'オーナー' : 'スタッフ'
  }</small>`;
  // 旧バージョン（端末内保存）のデータ
  const local = localStore.getState();
  const localCount = Object.keys(local.invoices || {}).length;
  $('#migrate-card').hidden = !localCount;
  $('#local-count').textContent = localCount;
  renderMembers();
  renderCustomers();
}

// 取引先の区分（報告書の卸売・小売）
function renderCustomers() {
  const s = store.getState();
  const map = new Map();
  for (const inv of Object.values(s.invoices)) {
    const id = customerIdOf(inv);
    const e = map.get(id) || { id, name: inv.customer || '（名前なし）', count: 0 };
    e.count++;
    map.set(id, e);
  }
  const types = customerTypes();
  const list = [...map.values()].sort((a, b) => (types[b.id] && types[b.id] !== '小売') - (types[a.id] && types[a.id] !== '小売') || b.count - a.count);
  $('#customer-list').innerHTML = list.length
    ? `<ul class="simple">${list
        .map(
          (c) => `<li><div>${esc(c.name)}<br><small class="muted">請求書${c.count}件</small></div>
          <select data-customer="${esc(c.id)}" data-name="${esc(c.name)}" aria-label="${esc(c.name)}の区分">${REPORT_COLUMNS.slice()
            .reverse()
            .map((t) => `<option ${(types[c.id] || '小売') === t ? 'selected' : ''}>${t}</option>`)
            .join('')}</select></li>`,
        )
        .join('')}</ul>`
    : '<p class="muted">請求書を取り込むと、取引先が並びます。</p>';
}
$('#customer-list').addEventListener('change', (e) => {
  const sel = e.target.closest('select[data-customer]');
  if (sel) store.setCustomerType(sel.dataset.customer, sel.dataset.name, sel.value).catch(fail);
});


// ---------- 商品CSVでマスタ更新 ----------
let productPlan = null;
$('#product-csv-input').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  const box = $('#product-csv-preview');
  if (!f) return;
  try {
    const text = await readCsvText(f);
    const infomart = isInfomartProductCsv(text);
    if (!infomart && !isTanomuProductCsv(text)) throw new Error('タノム・インフォマートの商品CSVとして読み取れませんでした（請求CSVは「取込」へ）');
    const items = infomart ? parseInfomartProductCsv(text) : parseTanomuProductCsv(text);
    productPlan = (infomart ? planInfomartProducts : planMasterUpdate)(items, store.getState().products);
    const pl = productPlan;
    pl.stock = infomart ? [] : stockOf(items);
    box.innerHTML = `
      <div class="csv-plan">
        <p><b>${items.length}商品</b>を読み込みました。</p>
        <ul class="plain">
          <li>既存の商品を更新：<b>${pl.updates.length}件</b>（うち単価の変更 ${pl.priceChanged}件${
            pl.autoFixed ? `、仮登録の商品を確定 ${pl.autoFixed}件` : ''
          }）</li>
          <li>新しく追加：<b>${pl.creates.length}件</b>（うち要確認 ${pl.reviewNew}件）</li>
          <li>変更なし：${pl.unchanged}件</li>
          ${pl.stock.length ? `<li>今日の在庫として残す：在庫のある商品 ${pl.stock.filter((x) => x.qty > 0).length}件</li>` : ''}
          ${pl.styled ? `<li>ワインのタイプを付ける・変える：${pl.styled}件</li>` : ''}
          ${
            pl.renamed.length
              ? `<li>タノムで商品名が変わった商品：${pl.renamed.length}件（新しい商品にせず、今の商品に名前を追加します）</li>`
              : ''
          }
          ${
            pl.caseKept.length
              ? `<li>入数がタノムと違う商品：${pl.caseKept.length}件（手で直した入数をそのまま使います）</li>`
              : ''
          }
          ${
            pl.volumeConflicts.length
              ? `<li class="warn-text">容量がマスタと食い違う商品：${pl.volumeConflicts.length}件（書き換えずに「要確認」を付けます）</li>`
              : ''
          }
        </ul>
        <div class="row end">
          <button class="btn" data-plan-cancel>取り消し</button>
          <button class="btn primary" data-plan-apply ${pl.updates.length + pl.creates.length + pl.stock.length ? '' : 'disabled'}>反映する</button>
        </div>
      </div>`;
  } catch (err) {
    box.innerHTML = `<p class="error-text">${esc(err.message)}</p>`;
  }
});
$('#product-csv-preview').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if ('planCancel' in b.dataset) {
    productPlan = null;
    $('#product-csv-preview').innerHTML = '';
  } else if ('planApply' in b.dataset && productPlan) {
    b.disabled = true;
    try {
      const n = await store.applyProductPlan(productPlan, (i, total) => (b.textContent = `反映中 ${i}/${total}`));
      if (productPlan.stock.length) await store.saveStock(today(), productPlan.stock);
      $('#product-csv-preview').innerHTML = `<p class="muted">${n}件を反映しました。${productPlan.stock.length ? '在庫は「分析」に出ます。' : ''}${productPlan.reviewNew ? '下の「要確認」で、推測した品目を確認してください。' : ''}</p>`;
      productPlan = null;
    } catch (err) {
      b.disabled = false;
      fail(err);
    }
  }
});

$('#migrate-btn').addEventListener('click', async (e) => {
  const btn = e.target;
  btn.disabled = true;
  try {
    const n = await store.importData(localStore.getState(), (i, total) => {
      $('#migrate-progress').textContent = `${i}/${total}件を移しています…`;
    });
    $('#migrate-progress').textContent = `${n}件を移しました。`;
    if (confirm('移行が完了しました。この端末内の古いデータを削除しますか？')) {
      localStorage.removeItem('cadelk.sakeReport.v1');
      location.reload();
    }
  } catch (err) {
    fail(err);
  } finally {
    btn.disabled = false;
  }
});

$('#backup-btn').addEventListener('click', () => {
  const d = new Date().toISOString().slice(0, 10);
  download(`販売数量_バックアップ_${d}.json`, store.exportJson(), 'application/json');
});
$('#restore-input').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || !confirm('バックアップの請求書と手動登録の商品を、店舗のデータに追加しますか？（同じ請求番号は上書きされます）'))
    return;
  try {
    const n = await store.importData(JSON.parse(await f.text()));
    alert(`${n}件の請求書を取り込みました`);
  } catch (err) {
    fail(err);
  }
});

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- 描画 ----------
function render() {
  if (!session.storeId) return;
  const s = store.getState().store;
  if (s) $('#store-name').textContent = s.name;
  const active = document.querySelector('.tab.active')?.id;
  const waiting = derived().waiting.length;
  $('#buy-badge').hidden = !waiting;
  $('#buy-badge').textContent = waiting;
  if (active === 'tab-import') {
    renderPending();
    renderDeliveries();
    renderInvoiceList();
    renderPurchases();
  }
  if (active === 'tab-analysis') renderReport();
  if (active === 'tab-tax') {
    renderFySelect();
    renderOfficial(store.getState().lines);
  }
  renderProducts();
  if (active === 'tab-month') renderMonth(); // 未登録の件数を使うので商品のあと
  if (active === 'tab-admin') {
    renderSettings();
    if (!renderInvites.done) {
      renderInvites.done = true;
      renderInvites();
    }
  } else {
    renderInvites.done = false;
  }
  updateSyncStatus();
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// 開発確認用
window.__cadelk = { store, account, session };
