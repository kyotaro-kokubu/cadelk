// Storage（仕入の原本）のルールのテスト。firestore と storage のエミュレータ起動中に `npm run test:rules`
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';

let env;
const MEMBER = { uid: 'm1', email: 'm@example.com' };
const STRANGER = { uid: 'x1', email: 'x@example.com' };
// 置いたファイルは clearStorage の後もルールからは見えることがあるので、テストごとに別の名前にする
let NAME;
let n = 0;
const PDF = { contentType: 'application/pdf' };
const bytes = new TextEncoder().encode('%PDF-1.4 test');

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-cadelk',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
    storage: { rules: readFileSync('storage.rules', 'utf8'), host: '127.0.0.1', port: 9199 },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  NAME = (++n).toString(16).padStart(64, '0') + '.pdf';
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'stores/s1/members', MEMBER.uid), { role: 'owner', email: MEMBER.email }));
});
const st = (u) => (u ? env.authenticatedContext(u.uid, { email: u.email, email_verified: true }) : env.unauthenticatedContext()).storage();

test('メンバーは原本を置けて、読める', async () => {
  const ref = st(MEMBER).ref(`stores/s1/originals/${NAME}`);
  await assertSucceeds(ref.put(bytes, PDF));
  await assertSucceeds(ref.getMetadata());
});

test('上書き・削除はできない', async () => {
  const ref = st(MEMBER).ref(`stores/s1/originals/${NAME}`);
  await assertSucceeds(ref.put(bytes, PDF));
  await assertFails(ref.put(bytes, PDF));
  await assertFails(ref.delete());
});

test('メンバーでない人・ログインしていない人は読めず、置けない。ほかの店舗にも置けない', async () => {
  await assertSucceeds(st(MEMBER).ref(`stores/s1/originals/${NAME}`).put(bytes, PDF));
  for (const u of [STRANGER, null]) {
    await assertFails(st(u).ref(`stores/s1/originals/${NAME}`).getMetadata());
    await assertFails(st(u).ref(`stores/s1/originals/${'b'.repeat(64)}.pdf`).put(bytes, PDF));
  }
  await assertFails(st(MEMBER).ref(`stores/s2/originals/${NAME}`).put(bytes, PDF));
});

test('名前（ハッシュ＋拡張子）・種類・大きさが違うものは置けない', async () => {
  const s = st(MEMBER);
  await assertFails(s.ref('stores/s1/originals/請求書.pdf').put(bytes, PDF));
  await assertFails(s.ref(`stores/s1/originals/${'c'.repeat(64)}.exe`).put(bytes, PDF));
  await assertFails(s.ref(`stores/s1/originals/${'d'.repeat(64)}.pdf`).put(bytes, { contentType: 'text/html' }));
  await assertFails(s.ref(`stores/s1/other/${NAME}`).put(bytes, PDF));
  await assertFails(s.ref(`stores/s1/originals/${'e'.repeat(64)}.pdf`).put(new Uint8Array(20 * 1024 * 1024), PDF));
  await assertSucceeds(s.ref(`stores/s1/originals/${'f'.repeat(64)}.jpg`).put(bytes, { contentType: 'image/jpeg' }));
});
