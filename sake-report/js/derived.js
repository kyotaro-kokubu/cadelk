// 保存データから計算する値（売上の明細・納品書の照合・仕入）。元データが変わったときだけ計算し直す
import * as store from './cloud-store.js';
import { matchDeliveries } from './deliveries.js';
import { effectivePurchases } from './purchases.js';

const d2 = (n) => String(n).padStart(2, '0');
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}/${d2(d.getMonth() + 1)}/${d2(d.getDate())}`;
};

let memo = null;
export function derived() {
  const s = store.getState();
  const deps = [s.lines, s.invoices, s.deliveries, s.purchases, today()];
  if (memo && deps.every((v, i) => v === memo.deps[i])) return memo.value;
  const match = matchDeliveries(s.deliveries.flatMap((d) => d.lines), s.lines, s.invoices, today());
  const item = (l, customer, source) => ({ date: l.date, amount: Number(l.amount) || 0, source, customer });
  // 売上＝請求（確定）＋まだ請求されていない納品（速報）
  const sales = [
    ...s.lines.map((l) => item(l, l.customer || s.invoices[l.invoiceNo]?.customer, s.invoices[l.invoiceNo]?.source === 'infomart' ? 'infomart' : 'tanomu')),
    ...match.provisional.map((l) => item(l, l.customer, 'tanomu')),
  ];
  const purchases = effectivePurchases(s.purchases);
  const waiting = s.purchases.filter((p) => p.status !== '確定').sort((a, b) => a.date.localeCompare(b.date));
  memo = { deps, value: { match, sales, sold: [...s.lines, ...match.provisional], purchases, waiting } };
  return memo.value;
}
