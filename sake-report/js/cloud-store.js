// 店舗のデータ（商品マスタ・請求書）を Firestore と同期する。
// 画面側は従来どおり同期的に getState() / findProduct() を使い、変更は onChange で通知する。
import {
  doc,
  collection,
  onSnapshot,
  getDocsFromServer,
  query,
  orderBy,
  limit,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  arrayUnion,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './firebase.js';
import { nameKey, cleanName, looseKey } from './normalize.js';

export const SEED_VERSION = 1;

let storeId = null;
let user = null;
let unsub = [];
const cache = { products: [], invoices: {}, lines: [], customers: {}, deliveries: [], purchases: [], stock: null, store: null, ready: { products: false, invoices: false } };
let keyIndex = new Map();
let codeIndex = new Map();
let looseIndex = new Map();
let notify = () => {};

export function start(sid, currentUser, onChange) {
  stop();
  storeId = sid;
  user = currentUser;
  notify = onChange;
  unsub.push(
    onSnapshot(doc(db, 'stores', sid), (s) => {
      cache.store = s.data() || null;
      notify('store');
    }),
    onSnapshot(collection(db, 'stores', sid, 'products'), (snap) => {
      cache.products = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      rebuildIndex();
      cache.ready.products = true;
      notify('products');
    }),
    onSnapshot(collection(db, 'stores', sid, 'invoices'), (snap) => {
      cache.invoices = {};
      cache.lines = [];
      for (const d of snap.docs) {
        const { lines = [], ...meta } = d.data();
        cache.invoices[d.id] = { invoiceNo: d.id, ...meta, lineCount: lines.length };
        cache.lines.push(...lines);
      }
      cache.ready.invoices = true;
      notify('invoices');
    }),
    // 取引先ごとの設定（報告書の卸売・小売の区分）
    onSnapshot(collection(db, 'stores', sid, 'customers'), (snap) => {
      cache.customers = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
      notify('customers');
    }),
    onSnapshot(collection(db, 'stores', sid, 'deliveries'), (snap) => {
      cache.deliveries = snap.docs.map((d) => d.data());
      notify('deliveries');
    }, console.warn),
    onSnapshot(collection(db, 'stores', sid, 'purchases'), (snap) => {
      cache.purchases = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      notify('purchases');
    }, console.warn),
    // タノムの商品CSVの在庫（取り込んだ日ごとに1件。画面には最新だけを使う）
    onSnapshot(query(collection(db, 'stores', sid, 'stocks'), orderBy('date', 'desc'), limit(1)), (snap) => {
      cache.stock = snap.docs[0]?.data() || null;
      notify('stock');
    }, console.warn),
  );
}

export function stop() {
  unsub.forEach((u) => u());
  unsub = [];
  cache.products = [];
  cache.invoices = {};
  cache.lines = [];
  cache.customers = {};
  cache.deliveries = [];
  cache.purchases = [];
  cache.stock = null;
  cache.store = null;
  cache.ready = { products: false, invoices: false };
  rebuildIndex();
}

function rebuildIndex() {
  keyIndex = new Map();
  codeIndex = new Map();
  looseIndex = new Map();
  for (const p of cache.products) {
    for (const k of p.keys || []) {
      if (!keyIndex.has(k)) keyIndex.set(k, p);
      // 年違い表記を無視したキー。容量・品目が食い違う候補が複数あるときは使わない
      const lk = looseKey(k);
      if (lk.length < 4) continue;
      const prev = looseIndex.get(lk);
      if (prev === undefined) looseIndex.set(lk, p);
      else if (prev && (prev.volumeMl !== p.volumeMl || prev.kind !== p.kind || prev.group !== p.group)) looseIndex.set(lk, null);
    }
    if (p.code && !codeIndex.has(p.code)) codeIndex.set(p.code, p);
  }
}

export const getState = () => cache;
export const getStoreId = () => storeId;

export function findProduct(line) {
  return (
    (line.code && codeIndex.get(line.code)) || keyIndex.get(line.key) || looseIndex.get(looseKey(line.key)) || null
  );
}

// ---- 商品マスタ ----
const productsCol = () => collection(db, 'stores', storeId, 'products');

export function upsertProduct(p) {
  const { id, ...data } = p;
  const ref = id ? doc(productsCol(), id) : doc(productsCol());
  return setDoc(ref, { ...data, updatedAt: serverTimestamp(), updatedBy: user.uid }, { merge: true });
}

export const deleteProduct = (id) => deleteDoc(doc(productsCol(), id));

export function addAlias(productId, rawName) {
  return updateDoc(doc(productsCol(), productId), { keys: arrayUnion(nameKey(rawName)) });
}

// タノム商品一覧から作った初期マスタを入れる（店舗作成時に一度だけ）
export async function seedProducts(seed, onProgress) {
  const items = seed.products;
  const CHUNK = 100;
  for (let i = 0; i < items.length; i += CHUNK) {
    const b = writeBatch(db);
    for (const s of items.slice(i, i + CHUNK)) {
      b.set(doc(productsCol(), `t${s.tanomuId}`), {
        tanomuId: s.tanomuId,
        name: cleanName(s.rawName),
        code: s.code || '',
        volumeMl: s.volumeMl,
        caseSize: s.caseSize ?? null,
        kind: s.kind,
        keys: [nameKey(s.rawName)],
        source: 'tanomu',
        updatedAt: serverTimestamp(),
      });
    }
    await b.commit();
    onProgress?.(Math.min(i + CHUNK, items.length), items.length);
  }
  await updateDoc(doc(db, 'stores', storeId), { seedVersion: SEED_VERSION });
}

// 商品CSVの反映（更新と新規追加をまとめて書き込む）
export async function applyProductPlan(plan, onProgress) {
  const ops = [
    ...plan.updates.map((u) => ({ ref: doc(productsCol(), u.id), data: u.changes })),
    ...plan.creates.map((c) => ({ ref: doc(productsCol()), data: c })),
  ];
  const CHUNK = 200;
  for (let i = 0; i < ops.length; i += CHUNK) {
    const b = writeBatch(db);
    for (const op of ops.slice(i, i + CHUNK)) {
      b.set(op.ref, { ...op.data, updatedAt: serverTimestamp(), updatedBy: user.uid }, { merge: true });
    }
    await b.commit();
    onProgress?.(Math.min(i + CHUNK, ops.length), ops.length);
  }
  return ops.length;
}

// ---- 取引先 ----
export function setCustomerType(id, name, type) {
  return setDoc(doc(db, 'stores', storeId, 'customers', id), { name, type, updatedAt: serverTimestamp(), updatedBy: user.uid }, { merge: true });
}

// ---- 請求書 ----
export const hasInvoice = (no) => !!cache.invoices[no];

export function saveInvoice(inv) {
  return setDoc(doc(db, 'stores', storeId, 'invoices', inv.invoiceNo), {
    invoiceDate: inv.invoiceDate,
    customer: inv.customer || '',
    total: inv.total || 0,
    importedAt: inv.importedAt || new Date().toISOString(),
    importedBy: user.uid,
    importedByName: user.displayName || user.email || '',
    source: inv.source || 'pdf',
    customerCode: inv.customerCode || '',
    lines: inv.lines,
  });
}

export const deleteInvoice = (no) => deleteDoc(doc(db, 'stores', storeId, 'invoices', no));

// ---- 在庫（同じ日に取り込み直したら置き換える） ----
export const saveStock = (date, items) =>
  setDoc(doc(db, 'stores', storeId, 'stocks', date.replace(/\//g, '-')), { date, items, updatedAt: new Date().toISOString(), updatedBy: user.uid });

// ---- 納品書（速報）・仕入 ----
async function saveAll(name, docs, onProgress) {
  const CHUNK = 200;
  for (let i = 0; i < docs.length; i += CHUNK) {
    const b = writeBatch(db);
    for (const [id, data] of docs.slice(i, i + CHUNK)) b.set(doc(db, 'stores', storeId, name, id), { ...data, updatedAt: new Date().toISOString(), updatedBy: user.uid });
    await b.commit();
    onProgress?.(Math.min(i + CHUNK, docs.length), docs.length);
  }
}
// 同じ納品番号は、あとから取り込んだ内容で置き換える
export const saveDeliveries = (list, onProgress) => saveAll('deliveries', list.map((d) => [d.deliveryNo.replace(/\//g, '-'), d]), onProgress);
export const deleteDelivery = (no) => deleteDoc(doc(db, 'stores', storeId, 'deliveries', no.replace(/\//g, '-')));
// 重複や仕入先の判定に使うので、端末のキャッシュではなくサーバーの最新を読む
export async function fetchPurchases() {
  const snap = await getDocsFromServer(collection(db, 'stores', storeId, 'purchases'));
  return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
}
export const savePurchases = (list) => saveAll('purchases', list.map(({ id, ...p }) => [id, p]));
export const deletePurchase = (id) => deleteDoc(doc(db, 'stores', storeId, 'purchases', id));

// 要確認の商品をまとめて確認済みにする
export async function markReviewed(ids) {
  const CHUNK = 200;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const b = writeBatch(db);
    for (const id of ids.slice(i, i + CHUNK)) b.update(doc(productsCol(), id), { needsReview: false, updatedAt: serverTimestamp(), updatedBy: user.uid });
    await b.commit();
  }
}

// ---- バックアップ ----
export function exportJson() {
  const invoices = Object.values(cache.invoices).map((i) => ({
    ...i,
    lines: cache.lines.filter((l) => l.invoiceNo === i.invoiceNo),
  }));
  return JSON.stringify({ storeName: cache.store?.name, products: cache.products, customers: cache.customers, invoices, deliveries: cache.deliveries, purchases: cache.purchases }, null, 2);
}

// 端末内（旧バージョン）のデータやバックアップをクラウドへ取り込む
export async function importData(data, onProgress) {
  const invoices = data.invoices
    ? Array.isArray(data.invoices)
      ? data.invoices
      : Object.values(data.invoices).map((i) => ({
          ...i,
          lines: (data.lines || []).filter((l) => l.invoiceNo === i.invoiceNo),
        }))
    : [];
  let done = 0;
  for (const inv of invoices) {
    await saveInvoice(inv);
    onProgress?.(++done, invoices.length);
  }
  if (data.deliveries?.length) await saveDeliveries(data.deliveries);
  if (data.purchases?.length) await savePurchases(data.purchases);
  // 手で登録した商品（タノム由来でないもの）だけ追加
  for (const p of data.products || []) {
    if (p.tanomuId || p.source === 'tanomu') continue;
    const exists = (p.keys || []).some((k) => keyIndex.has(k));
    if (!exists) await upsertProduct({ ...p, id: undefined });
  }
  return invoices.length;
}
