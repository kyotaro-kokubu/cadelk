// 仕入の書類の原本（PDF・写真）を Firebase Storage に置く・開く・取り出す
import { ref, uploadBytes, getMetadata, getDownloadURL, getBytes } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js';
import { storage } from './firebase.js';
import { getStoreId } from './cloud-store.js';
import { originalExt, originalFileName } from './purchases.js';

const MAX = 20 * 1024 * 1024;
const TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp' };
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

// 同じファイルを何度選んでも1つだけ置く（名前は中身のハッシュ）。p は付け先の書類（ダウンロード時の名前に使う）
export async function uploadOriginal(file, p) {
  const ext = originalExt(file.name, file.type);
  if (!ext) throw new Error(`${file.name}：PDFか写真（JPEG・PNG・HEIC）だけ保存できます`);
  if (file.size >= MAX) throw new Error(`${file.name}：20MBより大きいファイルは保存できません`);
  const buf = await file.arrayBuffer();
  const sha256 = hex(await crypto.subtle.digest('SHA-256', buf));
  const path = `stores/${getStoreId()}/originals/${sha256}.${ext}`;
  const r = ref(storage, path);
  const type = TYPES[ext];
  try {
    await getMetadata(r);
  } catch (e) {
    if (e.code !== 'storage/object-not-found') throw e;
    await uploadBytes(r, new Uint8Array(buf), {
      contentType: type,
      contentDisposition: `inline; filename*=UTF-8''${encodeURIComponent(originalFileName(p, ext))}`,
      customMetadata: { name: file.name },
    });
  }
  return { path, name: file.name, type, ext, size: file.size, sha256, uploadedAt: new Date().toISOString() };
}

const urls = new Map();
export const cachedUrl = (path) => urls.get(path) || '';
// 画面の「原本を見る」のリンクに、開ける URL を入れる（押してから取りに行くとスマホでは新しいタブが開けないため）
export async function fillOriginalLinks(root) {
  for (const a of root.querySelectorAll('a[data-orig]')) {
    const path = a.dataset.orig;
    if (!urls.has(path)) {
      try {
        urls.set(path, await getDownloadURL(ref(storage, path)));
      } catch (e) {
        console.warn('original url', e);
        a.textContent = '原本を開けません';
        continue;
      }
    }
    a.href = urls.get(path);
  }
}

export const originalBytes = async (p) => new Uint8Array(await getBytes(ref(storage, p.original.path)));
