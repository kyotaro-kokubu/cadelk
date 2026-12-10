// Firebase の初期化。localhost で ?emu を付けて開くとローカルのエミュレータに接続する。
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth,
  connectAuthEmulator,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  onAuthStateChanged,
  signOut,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore,
  connectFirestoreEmulator,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { getStorage, connectStorageEmulator } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js';
import { firebaseConfig } from './firebase-config.js';

const useEmulator =
  ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('emu');

export const configured = !!firebaseConfig || useEmulator;

let app, auth, db, storage;
if (configured) {
  app = initializeApp(useEmulator ? { apiKey: 'demo', projectId: 'demo-cadelk', authDomain: 'localhost' } : firebaseConfig);
  auth = getAuth(app);
  // オフライン（配達先で電波が弱い時など）でも使えるよう端末内にキャッシュする
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
  // 仕入の書類の原本（PDF・写真）の置き場
  storage = getStorage(app, useEmulator ? 'demo-cadelk.appspot.com' : undefined);
  if (useEmulator) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
    connectStorageEmulator(storage, '127.0.0.1', 9199);
  }
}
export { auth, db, storage, useEmulator };

export async function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  // ホーム画面から起動したPWA（iPhone）ではポップアップが使えないためリダイレクト
  const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (standalone) return signInWithRedirect(auth, provider);
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) {
      return signInWithRedirect(auth, provider);
    }
    throw e;
  }
}

export function watchAuth(cb) {
  getRedirectResult(auth).catch((e) => console.warn('redirect result', e));
  return onAuthStateChanged(auth, cb);
}

export const logout = () => signOut(auth);
