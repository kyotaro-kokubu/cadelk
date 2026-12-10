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

// 確定した書類から、仕入として数える明細を作る（二重に数えない）
// 請求書にある伝票は、納品書と金額が同じなら納品書の明細（区分を付けてある）を使い、違えば請求書の明細を使う
export function effectivePurchases(purchases) {
  const confirmed = purchases.filter((p) => p.status === '確定');
  const slip = (supplier, no) => `${supplierKey(supplier)}\u0000${slipKey(no)}`;
  const notes = new Map();
  for (const p of confirmed.filter((x) => x.docType === '納品書')) {
    const k = slipKey(p.slipNo) ? slip(p.supplier, p.slipNo) : `id:${p.id}`;
    notes.set(k, { p, items: itemsOf(p), sum: p.net });
  }
  const items = [];
  const diffs = [];
  const used = new Set();
  const invoicedMonths = new Set();
  let matched = 0;
  for (const inv of confirmed.filter((x) => x.docType === '請求書')) {
    const bySlip = new Map();
    for (const it of itemsOf(inv)) {
      const k = slip(inv.supplier, it.slipNo === inv.slipNo ? '' : it.slipNo);
      if (!bySlip.has(k)) bySlip.set(k, []);
      bySlip.get(k).push(it);
      invoicedMonths.add(`${supplierKey(inv.supplier)}\u0000${it.date.slice(0, 7)}`);
    }
    for (const [k, its] of bySlip) {
      const note = k.endsWith('\u0000') ? null : notes.get(k);
      const sum = its.reduce((s, x) => s + x.amount, 0);
      if (note && !used.has(k)) {
        used.add(k);
        if (note.sum === sum) {
          matched++;
          items.push(...note.items);
          continue;
        }
        diffs.push({ kind: '金額が違う', supplier: inv.supplier, slipNo: note.p.slipNo, date: note.p.date, note: note.sum, invoice: sum });
      }
      items.push(...its);
    }
  }
  for (const [k, v] of notes) {
    if (used.has(k)) continue;
    items.push(...v.items);
    if (invoicedMonths.has(`${supplierKey(v.p.supplier)}\u0000${v.p.date.slice(0, 7)}`))
      diffs.push({ kind: '請求書にない納品書', supplier: v.p.supplier, slipNo: v.p.slipNo, date: v.p.date, note: v.sum, invoice: null });
  }
  return { items, diffs, matched };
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
// まとめてダウンロードの期間（年と月。新しい順）
export function downloadPeriods(purchases) {
  const months = [...new Set(purchases.filter((p) => p.status === '確定').map((p) => p.date.slice(0, 7)))].sort().reverse();
  const out = [];
  for (const m of months) {
    const y = m.slice(0, 4);
    if (!out.some((x) => x.key === y)) out.push({ key: y, label: `${y}年（1〜12月）` });
    out.push({ key: m, label: `${y}年${Number(m.slice(5))}月` });
  }
  return out;
}
// 期間の確定した書類と、ZIPの中の名前（月のフォルダ。同じ名前は番号を付けて分ける）
export function downloadPlan(purchases, key) {
  const list = purchases.filter((p) => p.status === '確定' && (p.date.startsWith(key + '/') || p.date.slice(0, 7) === key)).sort((a, b) => a.date.localeCompare(b.date) || a.supplier.localeCompare(b.supplier, 'ja'));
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
