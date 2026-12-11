// 仕入（納品書＝速報、仕入先の請求書＝確定）の読み込み・検算・自動保存の判定・照合

export const USES = ['在庫用', '取り寄せ', '直送'];
export const DOC_TYPES = ['納品書', '請求書'];
const n = (v) => Math.round(Number(String(v ?? 0).replace(/[¥,\s]/g, '')) || 0);
const pad = (d) => String(d || '').trim().replace(/-/g, '/').replace(/\/(\d)(?=\/|$)/g, '/0$1');
const slipKey = (s) => String(s || '').normalize('NFKC').replace(/[\s-]/g, '').replace(/^0+(?=.)/, '');
export const supplierKey = (s) =>
  String(s || '').normalize('NFKC').replace(/株式会社|有限会社|合同会社|\((株|有|同)\)|[\s.・]/g, '').toLowerCase();

// AIで読み取った結果のJSON（{ "purchases": [ … ] } または配列）を保存する形にそろえる
export function parsePurchaseJson(text) {
  let data = JSON.parse(text);
  if (!Array.isArray(data)) data = data.purchases;
  if (!Array.isArray(data)) throw new Error('仕入の読み取り結果ではありません（purchases がありません）');
  return data.map((d, i) => normalizePurchase(d, i));
}
export const isPurchaseJson = (text) => /"purchases"\s*:/.test(text.slice(0, 2000)) || /^\s*\[\s*\{[^}]*"supplier"/.test(text.slice(0, 2000));

export function normalizePurchase(d, i = 0) {
  const at = `${i + 1}件目`;
  if (!d.supplier) throw new Error(`${at}：仕入先（supplier）がありません`);
  const docType = d.docType || '納品書';
  if (!DOC_TYPES.includes(docType)) throw new Error(`${at}：書類の種類（docType）は納品書か請求書にしてください`);
  const date = pad(d.date);
  if (!/^\d{4}\/\d\d\/\d\d$/.test(date)) throw new Error(`${at}：日付（date）が読めません`);
  const lines = (d.lines || []).map((l) => ({
    name: String(l.name || '').trim(),
    qty: Number(l.qty) || 0,
    unitPrice: Number(l.unitPrice) || 0,
    amount: n(l.amount),
    use: USES.includes(l.use) ? l.use : '在庫用',
    slipNo: String(l.slipNo || d.slipNo || '').trim(),
    date: l.date ? pad(l.date) : date,
  }));
  const p = {
    supplier: String(d.supplier).trim(), docType, date, slipNo: String(d.slipNo || '').trim(),
    net: n(d.net), tax: n(d.tax), total: n(d.total), lines, file: String(d.file || ''), note: String(d.note || ''),
    status: d.status === '確定' ? '確定' : '確認待ち',
  };
  // 原本（アプリに保存したPDF・写真）。読み取り結果のJSONからは来ない。手で直したときに消さないよう引き継ぐ
  if (d.original?.path) p.original = d.original;
  return { id: d.id || purchaseId(p), ...p };
}

// 同じ書類を2回取り込んでも1件になるように、仕入先・種類・番号（なければ日付と金額）で決める
export function purchaseId(p) {
  const key = [supplierKey(p.supplier), p.docType, slipKey(p.slipNo) || `${p.date}_${p.total}`].join('_');
  return key.replace(/[\/.#$[\]]/g, '-').slice(0, 300);
}

// 検算：税抜＋消費税＝合計、明細の合計＝税抜
export function checkPurchase(p) {
  const errors = [];
  if (p.net + p.tax !== p.total) errors.push(`税抜＋消費税が合計と合いません（差 ${(p.net + p.tax - p.total).toLocaleString('ja-JP')}円）`);
  if (p.lines.length) {
    const sum = p.lines.reduce((s, l) => s + l.amount, 0);
    if (sum !== p.net)
      errors.push(sum === p.total && p.tax ? '明細の金額が税込で読み取られているようです' : `明細の合計が税抜合計と合いません（差 ${(sum - p.net).toLocaleString('ja-JP')}円）`);
  }
  return errors;
}

// 取り込んだ書類を「保存／確認待ち／飛ばす」に分ける。existing は保存済みと確認待ちの書類すべて
// auto：検算が合い、保存したことがある仕入先で、同じ書類がまだないものだけを保存に回す
export function planImport(list, existing, auto) {
  const all = [...existing];
  const save = [];
  const waiting = [];
  const skipped = [];
  for (const p of list) {
    const same = all.filter((x) => supplierKey(x.supplier) === supplierKey(p.supplier) && x.docType === p.docType);
    const no = slipKey(p.slipNo);
    const dup = all.find((x) => x.id === p.id) || (no && same.find((x) => slipKey(x.slipNo) === no));
    if (dup?.status === '確定') {
      skipped.push({ p, dup, reasons: [dup.net === p.net && dup.total === p.total ? '保存済みの書類と同じ' : '同じ番号の保存済みの書類と金額が違う（内容を確認してください）'] });
      continue;
    }
    // 自動のときは、確認待ちの書類（人が直している途中かもしれない）を上書きしない
    if (dup && auto) {
      waiting.push({ p: dup, src: p, reasons: ['すでに確認待ちにある'], kept: true });
      continue;
    }
    const reasons = auto ? holdReasons(p, all, same, no) : [];
    const doc = { ...p, ...(dup?.original && !p.original ? { original: dup.original } : {}), id: dup?.id || p.id, status: auto && !reasons.length ? '確定' : '確認待ち', autoSaved: auto && !reasons.length };
    if (doc.autoSaved) save.push({ p: doc, reasons });
    else waiting.push({ p: doc, reasons });
    if (dup) all.splice(all.indexOf(dup), 1);
    all.push(doc);
  }
  return { save, waiting, skipped };
}
function holdReasons(p, all, same, no) {
  const out = checkPurchase(p);
  if (!p.lines.length && !p.tax) out.push('明細も消費税もなく、検算できない');
  if (!all.some((x) => x.status === '確定' && supplierKey(x.supplier) === supplierKey(p.supplier))) out.push('初めての仕入先');
  // 番号のない書類は、同じ日の書類があれば同じものかもしれない
  if (same.some((x) => x.date === p.date && (!no || !slipKey(x.slipNo)))) out.push('伝票番号がなく、同じ日の書類がすでにある');
  return out;
}

// 明細がない書類や、明細と合計の差は「在庫用」の1行として数える（合計額がいつも正）
function itemsOf(p) {
  const sum = p.lines.reduce((s, l) => s + l.amount, 0);
  const items = p.lines.map((l, i) => ({ ...l, purchaseId: p.id, index: i, supplier: p.supplier, docType: p.docType }));
  if (sum !== p.net) items.push({ name: '（明細との差）', qty: 0, amount: p.net - sum, use: '在庫用', slipNo: p.slipNo, date: p.date, purchaseId: p.id, index: -1, supplier: p.supplier, docType: p.docType });
  return items;
}

const dayNo = (d) => Date.UTC(d.slice(0, 4), d.slice(5, 7) - 1, d.slice(8)) / 86400000;
const NEAR = 14; // 番号が違う納品書と請求書の伝票を、同じものとみなす日付の差（発注日と納品日のずれ）
// 締めの請求書（月末の日付か、伝票が2つ以上）が受け持つ期間に入っているか。期間は前の月の同じ日の翌日から請求日まで（月末ならその月）
function coversDate(inv, slips, date) {
  const [y, m, d] = inv.date.split('/').map(Number);
  const monthEnd = d === new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (!monthEnd && slips < 2) return false;
  const from = monthEnd ? Date.UTC(y, m - 1, 1) : Date.UTC(y, m - 2, Math.min(d, new Date(Date.UTC(y, m - 1, 0)).getUTCDate()) + 1);
  return dayNo(date) >= from / 86400000 && date <= inv.date;
}

// 確定した書類から、仕入として数える明細を作る（二重に数えない）。納品書は速報、請求書が最終
// 1. 伝票番号が同じ納品書を消し込む。金額も同じなら納品書の明細（区分を付けてある）を使い、違えば請求書の明細を使う
// 2. 番号が合わないもの（タノムの発注番号など）は、同じ仕入先・同じ金額・近い日付の伝票で消し込む
// 3. 締めの請求書が届いた期間の納品書は、請求書になくても数えない（差の一覧に出す）。届いていなければ「請求待ち」として数える
// notes：納品書の id → { state: 消込済み／金額が違う／請求書にない／請求待ち, invoiceId }
export function effectivePurchases(purchases) {
  const confirmed = purchases.filter((p) => p.status === '確定');
  const invoices = confirmed.filter((p) => p.docType === '請求書');
  const left = new Set(confirmed.filter((p) => p.docType === '納品書')); // まだ消し込んでいない納品書
  const notes = new Map();
  const items = [];
  const diffs = [];
  let matched = 0;
  const groups = []; // 請求書を伝票ごとに分けたもの（伝票番号のない明細は日付ごと）
  const slips = new Map();
  for (const inv of invoices) {
    const by = new Map();
    for (const it of itemsOf(inv)) {
      const no = it.slipNo === inv.slipNo ? '' : slipKey(it.slipNo);
      const k = no || `date:${it.date}`;
      if (!by.has(k)) by.set(k, { inv, supplier: supplierKey(inv.supplier), no, date: it.date, items: [], sum: 0 });
      const g = by.get(k);
      g.items.push(it);
      g.sum += it.amount;
    }
    slips.set(inv, by.size);
    groups.push(...by.values());
  }
  const clear = (g, p, state) => {
    g.note = p;
    left.delete(p);
    notes.set(p.id, { state, invoiceId: g.inv.id });
  };
  for (const g of groups) {
    const p = g.no && [...left].find((x) => supplierKey(x.supplier) === g.supplier && slipKey(x.slipNo) === g.no);
    if (!p) continue;
    if (p.net === g.sum) {
      matched++;
      clear(g, p, '消込済み');
      g.items = itemsOf(p);
    } else {
      clear(g, p, '金額が違う');
      diffs.push({ kind: '金額が違う', supplier: g.inv.supplier, slipNo: p.slipNo, date: p.date, note: p.net, invoice: g.sum });
    }
  }
  const pairs = [];
  for (const p of left)
    for (const g of groups) {
      if (g.note || g.supplier !== supplierKey(p.supplier) || g.sum !== p.net || !p.net) continue;
      if (p.date > g.inv.date) continue; // 請求日より後の納品書は、その請求書には載らない（同じ金額の注文の繰り返し）
      const gap = Math.abs(dayNo(g.date) - dayNo(p.date));
      // 請求書に納品日がなく請求日になっているときは、請求の期間に入っていればよい
      if (gap <= NEAR || (g.date === g.inv.date && coversDate(g.inv, slips.get(g.inv), p.date))) pairs.push({ p, g, gap });
    }
  for (const { p, g } of pairs.sort((x, y) => x.gap - y.gap)) {
    if (g.note || !left.has(p)) continue;
    matched++;
    const date = g.date; // 数える日は請求書の納品日に合わせる（請求日しかなければ納品書の日付）
    clear(g, p, '消込済み');
    g.items = itemsOf(p).map((x) => (date === g.inv.date ? x : { ...x, date }));
  }
  for (const g of groups) items.push(...g.items);
  for (const p of left) {
    const inv = invoices.find((x) => supplierKey(x.supplier) === supplierKey(p.supplier) && coversDate(x, slips.get(x), p.date));
    if (inv) {
      notes.set(p.id, { state: '請求書にない', invoiceId: inv.id });
      diffs.push({ kind: '請求書にない納品書', supplier: p.supplier, slipNo: p.slipNo, date: p.date, note: p.net, invoice: null });
    } else {
      notes.set(p.id, { state: '請求待ち', invoiceId: '' });
      items.push(...itemsOf(p));
    }
  }
  return { items, diffs, matched, notes };
}

// ---- 原本のダウンロード ----
const safe = (s) => String(s || '').normalize('NFKC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
// 原本の拡張子（中身の種類かファイル名から）
export function originalExt(name, type) {
  const fromName = /\.([a-z0-9]{2,5})$/i.exec(name || '')?.[1]?.toLowerCase();
  const byType = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/heif': 'heif', 'image/webp': 'webp' }[type];
  const ext = byType || fromName;
  return ['pdf', 'jpg', 'jpeg', 'png', 'heic', 'heif', 'webp'].includes(ext) ? ext : '';
}
// ダウンロードしたときの名前：日付_仕入先_種類_伝票番号.拡張子
export function originalFileName(p, ext = p.original?.ext || originalExt(p.original?.name, p.original?.type) || 'pdf') {
  return [p.date.replaceAll('/', '-'), safe(p.supplier), p.docType, p.slipNo && safe(p.slipNo)].filter(Boolean).join('_') + '.' + ext;
}
// まとめてダウンロードの期間（年と月。新しい順）。docType：請求書か納品書（確定申告に使うのは請求書なので混ぜない）
export function downloadPeriods(purchases, docType) {
  const months = [...new Set(purchases.filter((p) => p.status === '確定' && p.docType === docType).map((p) => p.date.slice(0, 7)))].sort().reverse();
  const out = [];
  for (const m of months) {
    const y = m.slice(0, 4);
    if (!out.some((x) => x.key === y)) out.push({ key: y, label: `${y}年（1〜12月）` });
    out.push({ key: m, label: `${y}年${Number(m.slice(5))}月` });
  }
  return out;
}
// 期間の確定した書類と、ZIPの中の名前（月のフォルダ。同じ名前は番号を付けて分ける）
export function downloadPlan(purchases, key, docType) {
  const list = purchases.filter((p) => p.status === '確定' && p.docType === docType && (p.date.startsWith(key + '/') || p.date.slice(0, 7) === key)).sort((a, b) => a.date.localeCompare(b.date) || a.supplier.localeCompare(b.supplier, 'ja'));
  const used = new Set();
  return list.map((p) => {
    if (!p.original?.path) return { p, path: '' };
    const base = `${p.date.slice(0, 7).replace('/', '-')}/${originalFileName(p)}`;
    let name = base;
    for (let i = 2; used.has(name); i++) name = base.replace(/(\.[a-z0-9]+)$/, `(${i})$1`);
    used.add(name);
    return { p, path: name };
  });
}
// 一覧表（Excelで開けるよう BOM 付きの CSV）
export function downloadCsv(plan) {
  const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
  const rows = [['日付', '仕入先', '書類', '伝票番号', '税抜', '消費税', '合計', '原本']];
  for (const { p, path } of plan) rows.push([p.date, p.supplier, p.docType, p.slipNo, p.net, p.tax, p.total, path || '（原本なし）']);
  return '\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
