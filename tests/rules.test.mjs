// Firestore セキュリティルールのテスト（エミュレータ起動中に `npm run test:rules`）
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch, Timestamp, collection, query, where, getDocs } from 'firebase/firestore';

let env;
const OWNER = { uid: 'owner1', email: 'sakata@example.com' };
const STAFF = { uid: 'staff1', email: 'staff@example.com' };
const STRANGER = { uid: 'stranger', email: 'x@example.com' };
const SID = 'store1';

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-cadelk',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(() => env.cleanup());
beforeEach(() => env.clearFirestore());

const dbOf = (u) => env.authenticatedContext(u.uid, { email: u.email, email_verified: true }).firestore();

// 管理者（店舗を作れる人）の登録と初期データはコンソール側で入れる想定なので、ルールを無視して書く
async function seedAdmin(email = OWNER.email) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await setDoc(doc(fs, 'admins', email), { note: 'test' });
    await setDoc(doc(fs, 'seeds', 'tanomu'), { products: [{ tanomuId: 1 }] });
  });
}

async function createStore(u = OWNER, sid = SID, { admin = true } = {}) {
  if (admin) await seedAdmin(u.email);
  const db = dbOf(u);
  const b = writeBatch(db);
  b.set(doc(db, 'stores', sid), { name: 'Ca del K', ownerUid: u.uid });
  b.set(doc(db, 'stores', sid, 'members', u.uid), { role: 'owner', email: u.email });
  b.set(doc(db, 'users', u.uid), { storeId: sid, email: u.email });
  return b.commit();
}

async function makeInvite(code = 'ABCD2345', days = 7) {
  const db = dbOf(OWNER);
  await setDoc(doc(db, 'invites', code), {
    storeId: SID,
    createdBy: OWNER.uid,
    expiresAt: Timestamp.fromMillis(Date.now() + days * 86400e3),
    usedBy: null,
  });
}

function joinBatch(u, code, sid = SID, role = 'staff') {
  const db = dbOf(u);
  const b = writeBatch(db);
  b.set(doc(db, 'stores', sid, 'members', u.uid), { role, email: u.email, inviteCode: code });
  b.update(doc(db, 'invites', code), { usedBy: u.uid });
  b.set(doc(db, 'users', u.uid), { storeId: sid, email: u.email });
  return b.commit();
}

test('オーナーは店舗を作成でき、データを読み書きできる', async () => {
  await assertSucceeds(createStore());
  const db = dbOf(OWNER);
  await assertSucceeds(setDoc(doc(db, 'stores', SID, 'products', 'p1'), { name: 'x' }));
  await assertSucceeds(getDoc(doc(db, 'stores', SID, 'products', 'p1')));
  await assertSucceeds(setDoc(doc(db, 'stores', SID, 'customers', 'c_001'), { type: '対小売業者' }));
  for (const c of ['deliveries', 'purchases', 'stocks']) await assertSucceeds(setDoc(doc(db, 'stores', SID, c, 'x1'), { date: '2026/12/01' }));
});

test('部外者は店舗のデータを読めない・書けない', async () => {
  await createStore();
  const db = dbOf(STRANGER);
  await assertFails(getDoc(doc(db, 'stores', SID)));
  await assertFails(getDoc(doc(db, 'stores', SID, 'products', 'p1')));
  await assertFails(setDoc(doc(db, 'stores', SID, 'invoices', 'i1'), { total: 1 }));
  await assertFails(getDocs(collection(db, 'stores', SID, 'invoices')));
  await assertFails(setDoc(doc(db, 'stores', SID, 'customers', 'c_001'), { type: '小売' }));
  await assertFails(getDocs(collection(db, 'stores', SID, 'customers')));
  for (const c of ['deliveries', 'purchases', 'stocks']) {
    await assertFails(getDocs(collection(db, 'stores', SID, c)));
    await assertFails(setDoc(doc(db, 'stores', SID, c, 'x1'), { date: '2026/12/01' }));
  }
});

test('未ログインでは何も読めない', async () => {
  await createStore();
  const db = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, 'stores', SID)));
  await assertFails(getDoc(doc(db, 'invites', 'ABCD2345')));
});

test('既存の店舗にオーナーとして割り込めない', async () => {
  await createStore();
  const db = dbOf(STRANGER);
  const b = writeBatch(db);
  b.set(doc(db, 'stores', SID, 'members', STRANGER.uid), { role: 'owner', email: STRANGER.email });
  await assertFails(b.commit());
});

test('有効な招待コードで参加でき、参加後はデータを読める', async () => {
  await createStore();
  await makeInvite();
  await assertSucceeds(joinBatch(STAFF, 'ABCD2345'));
  await assertSucceeds(getDoc(doc(dbOf(STAFF), 'stores', SID)));
});

test('招待コードは1回しか使えない', async () => {
  await createStore();
  await makeInvite();
  await joinBatch(STAFF, 'ABCD2345');
  await assertFails(joinBatch(STRANGER, 'ABCD2345'));
});

test('期限切れの招待コードでは参加できない', async () => {
  await createStore();
  await makeInvite('EXPD2345', -1);
  await assertFails(joinBatch(STAFF, 'EXPD2345'));
});

test('招待コードで勝手にオーナーにはなれない', async () => {
  await createStore();
  await makeInvite();
  await assertFails(joinBatch(STAFF, 'ABCD2345', SID, 'owner'));
});

test('招待コードを使わずに参加できない', async () => {
  await createStore();
  const db = dbOf(STRANGER);
  await assertFails(setDoc(doc(db, 'stores', SID, 'members', STRANGER.uid), { role: 'staff', inviteCode: 'NOPE2345' }));
  await assertFails(setDoc(doc(db, 'users', STRANGER.uid), { storeId: SID, email: '' }));
});

test('スタッフは招待コードを発行できない・招待一覧を見られない', async () => {
  await createStore();
  await makeInvite();
  await joinBatch(STAFF, 'ABCD2345');
  const db = dbOf(STAFF);
  await assertFails(
    setDoc(doc(db, 'invites', 'STAF2345'), {
      storeId: SID,
      createdBy: STAFF.uid,
      expiresAt: Timestamp.fromMillis(Date.now() + 86400e3),
      usedBy: null,
    }),
  );
  await assertFails(getDocs(query(collection(db, 'invites'), where('storeId', '==', SID))));
  await assertSucceeds(getDocs(query(collection(dbOf(OWNER), 'invites'), where('storeId', '==', SID))));
});

test('オーナーはスタッフを外せる。外されたスタッフは読めなくなる', async () => {
  await createStore();
  await makeInvite();
  await joinBatch(STAFF, 'ABCD2345');
  await assertSucceeds(deleteDoc(doc(dbOf(OWNER), 'stores', SID, 'members', STAFF.uid)));
  await assertFails(getDoc(doc(dbOf(STAFF), 'stores', SID, 'products', 'p1')));
});

test('スタッフはオーナーを外せない・自分をオーナーにできない', async () => {
  await createStore();
  await makeInvite();
  await joinBatch(STAFF, 'ABCD2345');
  const db = dbOf(STAFF);
  await assertFails(deleteDoc(doc(db, 'stores', SID, 'members', OWNER.uid)));
  await assertFails(updateDoc(doc(db, 'stores', SID, 'members', STAFF.uid), { role: 'owner' }));
  await assertFails(updateDoc(doc(db, 'stores', SID), { ownerUid: STAFF.uid }));
});

test('他人の所属情報(users)は読めない', async () => {
  await createStore();
  await assertFails(getDoc(doc(dbOf(STRANGER), 'users', OWNER.uid)));
});

test('管理者でないアカウントは店舗を作れない', async () => {
  await assertFails(createStore(STRANGER, 'store2', { admin: false }));
});

test('管理者でもメール未確認のトークンでは店舗を作れない', async () => {
  await seedAdmin(STRANGER.email);
  const db = env.authenticatedContext(STRANGER.uid, { email: STRANGER.email, email_verified: false }).firestore();
  const b = writeBatch(db);
  b.set(doc(db, 'stores', 'store3'), { name: 'x', ownerUid: STRANGER.uid });
  b.set(doc(db, 'stores', 'store3', 'members', STRANGER.uid), { role: 'owner', email: STRANGER.email });
  await assertFails(b.commit());
});

test('商品マスタの初期データは管理者だけが読める', async () => {
  await seedAdmin();
  await assertSucceeds(getDoc(doc(dbOf(OWNER), 'seeds', 'tanomu')));
  await assertFails(getDoc(doc(dbOf(STRANGER), 'seeds', 'tanomu')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'seeds', 'tanomu')));
  await assertFails(setDoc(doc(dbOf(OWNER), 'seeds', 'tanomu'), { products: [] }));
});

test('管理者一覧は自分の分しか見られず、誰も書き込めない', async () => {
  await seedAdmin();
  await assertSucceeds(getDoc(doc(dbOf(OWNER), 'admins', OWNER.email)));
  await assertFails(getDoc(doc(dbOf(STRANGER), 'admins', OWNER.email)));
  await assertFails(setDoc(doc(dbOf(STRANGER), 'admins', STRANGER.email), { x: 1 }));
  await assertFails(getDocs(collection(dbOf(OWNER), 'admins')));
});
