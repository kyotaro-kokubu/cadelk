// 店舗（マスタアカウント）とメンバー・招待コード
import {
  doc,
  collection,
  getDoc,
  getDocs,
  query,
  where,
  writeBatch,
  serverTimestamp,
  Timestamp,
  deleteDoc,
  onSnapshot,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './firebase.js';

const INVITE_DAYS = 7;
// 読み間違えやすい文字（0/O, 1/I/L）を除く
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function newCode() {
  const buf = crypto.getRandomValues(new Uint8Array(8));
  return [...buf].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

export function normalizeCode(s) {
  return String(s || '')
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

// ログイン中ユーザーの所属店舗を返す（未所属なら null）
export async function loadMembership(user) {
  const u = await getDoc(doc(db, 'users', user.uid));
  const storeId = u.exists() ? u.data().storeId : null;
  if (!storeId) return null;
  try {
    const [s, m] = await Promise.all([
      getDoc(doc(db, 'stores', storeId)),
      getDoc(doc(db, 'stores', storeId, 'members', user.uid)),
    ]);
    if (!s.exists() || !m.exists()) return null;
    return { storeId, store: s.data(), member: m.data() };
  } catch {
    return null; // メンバーから外された場合など
  }
}

// 店舗を新しく作れるアカウントか（admins/{メール} に登録されているか）
export async function canCreateStore(user) {
  if (!user?.email) return false;
  try {
    return (await getDoc(doc(db, 'admins', user.email))).exists();
  } catch {
    return false;
  }
}

// 商品マスタの初期データ（店舗を作れる人だけが読める）
export async function loadSeed() {
  const s = await getDoc(doc(db, 'seeds', 'tanomu'));
  if (!s.exists()) throw new Error('商品マスタの初期データが見つかりません');
  return s.data();
}

// 新しい店舗を作り、作成者をオーナーにする
export async function createStore(user, name) {
  const storeRef = doc(collection(db, 'stores'));
  const b = writeBatch(db);
  b.set(storeRef, { name, ownerUid: user.uid, createdAt: serverTimestamp(), seedVersion: 0 });
  b.set(doc(db, 'stores', storeRef.id, 'members', user.uid), memberData(user, 'owner'));
  b.set(doc(db, 'users', user.uid), { storeId: storeRef.id, email: user.email || '', updatedAt: serverTimestamp() });
  await b.commit();
  return storeRef.id;
}

function memberData(user, role, inviteCode) {
  const d = {
    role,
    email: user.email || '',
    displayName: user.displayName || '',
    joinedAt: serverTimestamp(),
  };
  if (inviteCode) d.inviteCode = inviteCode;
  return d;
}

// 招待コードで店舗に参加する
export async function joinWithCode(user, rawCode) {
  const code = normalizeCode(rawCode);
  if (code.length !== 8) throw new Error('招待コードは8文字です');
  const inv = await getDoc(doc(db, 'invites', code));
  if (!inv.exists()) throw new Error('招待コードが見つかりません');
  const d = inv.data();
  if (d.usedBy) throw new Error('この招待コードは使用済みです。オーナーに新しいコードを発行してもらってください');
  if (d.expiresAt.toMillis() < Date.now()) throw new Error('この招待コードは有効期限切れです');

  const b = writeBatch(db);
  b.set(doc(db, 'stores', d.storeId, 'members', user.uid), memberData(user, 'staff', code));
  b.update(doc(db, 'invites', code), { usedBy: user.uid, usedAt: serverTimestamp() });
  b.set(doc(db, 'users', user.uid), { storeId: d.storeId, email: user.email || '', updatedAt: serverTimestamp() });
  await b.commit();
  return d.storeId;
}

// ---- オーナー用 ----
export async function createInvite(user, storeId) {
  const code = newCode();
  const b = writeBatch(db);
  b.set(doc(db, 'invites', code), {
    storeId,
    createdBy: user.uid,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + INVITE_DAYS * 86400e3),
    usedBy: null,
  });
  await b.commit();
  return code;
}

export async function listInvites(storeId) {
  const snap = await getDocs(query(collection(db, 'invites'), where('storeId', '==', storeId)));
  return snap.docs.map((d) => ({ code: d.id, ...d.data() }));
}

export const deleteInvite = (code) => deleteDoc(doc(db, 'invites', code));

export function watchMembers(storeId, cb) {
  return onSnapshot(collection(db, 'stores', storeId, 'members'), (snap) =>
    cb(snap.docs.map((d) => ({ uid: d.id, ...d.data() }))),
  );
}

export const removeMember = (storeId, uid) => deleteDoc(doc(db, 'stores', storeId, 'members', uid));
