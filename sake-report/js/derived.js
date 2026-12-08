// 保存データから計算する値（売上の明細・納品書の照合・仕入）。元データが変わったときだけ計算し直す
import * as store from './cloud-store.js';
import { bottlesOf } from './master.js';
import { matchDeliveries } from './deliveries.js';
import { effectivePurchases, orderedFor } from './purchases.js';

const d2 = (n) => String(n).padStart(2, '0');
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}/${d2(d.getMonth() + 1)}/${d2(d.getDate())}`;
};

let memo = null;
export function derived() {
  const s = store.getState();
  const deps = [s.lines, s.invoices, s.deliveries, s.purchases, s.products, today()];
  if (memo && deps.every((v, i) => v === memo.deps[i])) return memo.value;
  const match = matchDeliveries(s.deliveries.flatMap((d) => d.lines), s.lines, s.invoices, today());
  const item = (l, customer, source) => ({ date: l.date, amount: Number(l.amount) || 0, source, customer, name: l.name, bottles: bottlesOf(l, store.findProduct(l)) });
  // 売上＝請求（確定）＋まだ請求されていない納品（速報）
  const sales = [
    ...s.lines.map((l) => item(l, l.customer || s.invoices[l.invoiceNo]?.customer, s.invoices[l.invoiceNo]?.source === 'infomart' ? 'infomart' : 'tanomu')),
    ...match.provisional.map((l) => item(l, l.customer, 'tanomu')),
  ];
  const purchases = effectivePurchases(s.purchases);
  // 仕入のあとで売上が入り、取り寄せらしいとわかった明細（まだ人が区分を決めていないもの）
  const late = purchases.items
    .filter((x) => x.use === '在庫用' && !x.useManual && x.index >= 0)
    .map((x) => ({ ...x, sale: orderedFor(x, sales, { siblings: purchases.items.filter((y) => y.purchaseId === x.purchaseId) }) }))
    .filter((x) => x.sale);
  const waiting = s.purchases.filter((p) => p.status !== '確定').sort((a, b) => a.date.localeCompare(b.date));
  memo = { deps, value: { match, sales, purchases, late, waiting } };
  return memo.value;
}
