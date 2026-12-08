// 画面で共通に使う小さな関数
export const $ = (s, el = document) => el.querySelector(s);
export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const fmt = (n, digits = 0) =>
  n ? n.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '';
export const yen = (n) => `${n < 0 ? '−' : ''}¥${Math.abs(Math.round(n || 0)).toLocaleString('ja-JP')}`;
export const num = (n) => Math.round(n || 0).toLocaleString('ja-JP');

// CSVの文字コードは UTF-8（タノム）と Shift_JIS（インフォマート）の両方がある
export async function readCsvText(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('shift_jis').decode(buf);
  }
}

// グラフの吹き出し。data-tip="1行目\n2行目" を付けた要素に、マウス・タップ・キーボードで表示する
let tip;
export function bindTips(root) {
  const show = (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (!t) return hide();
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'tip';
      document.body.append(tip);
    }
    tip.textContent = t.dataset.tip;
    tip.hidden = false;
    const r = t.getBoundingClientRect();
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
    tip.style.top = `${Math.max(8, r.top - tip.offsetHeight - 6)}px`;
  };
  const hide = () => tip && (tip.hidden = true);
  root.addEventListener('pointerover', show);
  root.addEventListener('pointerdown', show);
  root.addEventListener('focusin', show);
  root.addEventListener('pointerleave', hide);
  root.addEventListener('focusout', hide);
  addEventListener('scroll', hide, { passive: true });
}
