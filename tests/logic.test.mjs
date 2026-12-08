// 読み取り・照合・集計のテスト（すべて架空のデータ）
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInfomartCsv, isInfomartCsv, parseInfomartProductCsv, planInfomartProducts } from '../sake-report/js/infomart.js';
import { parseTanomuDeliveryCsv, isTanomuDeliveryCsv, matchDeliveries } from '../sake-report/js/deliveries.js';
import { parseTanomuCsv } from '../sake-report/js/csv-parser.js';
import { parsePurchaseJson, checkPurchase, effectivePurchases, orderedFor } from '../sake-report/js/purchases.js';
import { monthProgress, addMonths } from '../sake-report/js/progress.js';
import { styleFromCategories, typeOfStyle, countryOf, makesOf } from '../sake-report/js/style.js';
import { monthlyMix, monthsOf, yearOf } from '../sake-report/js/mix.js';

const H = ['請求No','請求先会員名','金額','請求金額','承認日','取引先名','伝票日付','伝票No','発送時コメント','送料','その他','税抜金額','商品名','規格・入数/単位','単価','数量','単位','商品金額','消費税区分','消費税率','備考'];
const csv = (rows) => ['[対象月],2026年 1月', H.map((h) => `[${h}]`).join(','), ...rows.map((r) => H.map((h) => r[h] ?? '').join(',')), '※ 請求一括の消費税は…'].join('\r\n');
const base = { 請求No: '111-1', 請求先会員名: 'ホテルX', 請求金額: '-', 承認日: '2026/2/3', 伝票日付: '2026/1/20', 送料: '0', その他: '0', 消費税率: '10', 単位: '本' };

test('インフォマート：請求番号ごとに1件、取引先名は明細に残し、数量0は飛ばす', () => {
  const t = csv([
    { ...base, 取引先名: '本体', 伝票No: '1', 金額: '5000', 税抜金額: '5000', 商品名: '赤A', 単価: '2500', 数量: '2', 商品金額: '5000' },
    { ...base, 取引先名: '本体', 伝票No: '1', 金額: '5000', 税抜金額: '5000', 商品名: '白B', 単価: '2500', 数量: '0', 商品金額: '0' },
    { ...base, 取引先名: 'レストラン', 伝票No: '2', 金額: '12000', 税抜金額: '12000', 商品名: '泡C', 単価: '12000', 数量: '1', 単位: 'C/S', 商品金額: '12000' },
  ]);
  assert.ok(isInfomartCsv(t));
  const [inv, ...more] = parseInfomartCsv(t);
  assert.equal(more.length, 0);
  assert.equal(inv.invoiceNo, 'IM-111-1');
  assert.equal(inv.invoiceDate, '2026/02/03');
  assert.deepEqual(inv.lines.map((l) => [l.customer, l.date, l.unit]), [['本体', '2026/01/20', '本'], ['レストラン', '2026/01/20', 'ケース']]);
  assert.equal(inv.total, 18700);
  assert.deepEqual(inv.warnings, []);
});

test('インフォマート：税込単価は税抜金額の列に合わせ、予約販売は知らせる', () => {
  const r = { ...base, 取引先名: '本体', 伝票No: '9', 金額: '2728', 税抜金額: '2728', 消費税区分: '税込', 発送時コメント: '4月納品予定' };
  const [inv] = parseInfomartCsv(csv([{ ...r, 商品名: '赤A', 単価: '1000', 数量: '1', 商品金額: '1000' }, { ...r, 商品名: '赤B', 単価: '2000', 数量: '1', 商品金額: '2000' }]));
  assert.equal(inv.lines.reduce((s, l) => s + l.amount, 0), 2728);
  assert.equal(inv.sumOk, true);
  assert.equal(inv.warnings.length, 1);
  assert.match(inv.warnings[0], /予約販売/);
});

test('インフォマート：合計が合わなければ知らせる', () => {
  const [inv] = parseInfomartCsv(csv([{ ...base, 取引先名: '本体', 伝票No: '1', 金額: '9999', 税抜金額: '9999', 商品名: '赤A', 単価: '100', 数量: '1', 商品金額: '100' }]));
  assert.equal(inv.sumOk, false);
});

test('インフォマート商品マスタ：小分類からタイプ、年違いは1つにまとめる', () => {
  const t = '［商品システムコード］,［商品名］,［食品小分類名］,［規格］,［入数］\n1,テスト生産者/ロッソ 2022,赤ワイン,,\n2,テスト生産者/ロッソ 2023,赤ワイン,,\n3,既存の泡ワイン,スパークリングワイン,,\n4,クール便代,送料・運賃,,';
  const plan = planInfomartProducts(parseInfomartProductCsv(t), [{ id: 'p', keys: ['既存の泡ワイン'] }]);
  assert.equal(plan.creates.length, 2);
  assert.equal(plan.creates[0].keys.length, 2);
  assert.equal(plan.creates[0].style, '赤');
  assert.equal(plan.creates[0].needsReview, true);
  assert.equal(plan.creates[1].group, '送料・手数料');
  assert.deepEqual(plan.updates, [{ id: 'p', changes: { style: 'その他の泡' } }]);
});

const DH = '納品番号,取引先コード,取引先名,店舗電話番号,納品日,対応状況,商品コード,商品名,規格,税区分名,税率,納品数,納品単位,単価,単位,金額(税抜)';
const IH = '請求番号,取引先コード,取引先名,請求日,取引日,商品コード,行名,規格,税率,請求数,単価,単位,金額(税抜)';
const d = (no, c, date, name, q, a) => `${no},,${c},,${date},納品済み,,${name},750ml,,10%,${q},本,${a / q},本,${a}`;
const iv = (no, c, idate, date, name, q, a) => `${no},,${c},${idate},${date},,${name},750ml,10%,${q},${a / q},本,${a}`;
const load = (ds, is, today) => {
  const t = [DH, ...ds].join('\n');
  assert.ok(isTanomuDeliveryCsv(t));
  const invs = is.length ? parseTanomuCsv([IH, ...is].join('\n')) : [];
  return matchDeliveries(parseTanomuDeliveryCsv(t).flatMap((x) => x.lines), invs.flatMap((x) => x.lines), Object.fromEntries(invs.map((x) => [x.invoiceNo, x])), today);
};

test('納品書：請求前の月は速報として数える', () => {
  const r = load([d(1, '店A', '2026/12/3', '赤A', 2, 4000)], [], '2026/12/08');
  assert.equal(r.provisional.length, 1);
  assert.equal(r.onlyDelivery.length, 0);
});

test('納品書：請求と同じ行は置き換わり、同じ内容が2行あれば数も見る。差は一覧へ', () => {
  const r = load(
    [d(1, '店A', '2026/11/3', '赤A', 2, 4000), d(2, '店A', '2026/11/3', '赤A', 2, 4000), d(3, '店B', '2026/11/10', '白B', 1, 2000), d(4, '店B', '2026/11/30', '泡C', 1, 3000)],
    [iv(9, '店A', '2026/11/30', '2026/11/3', '赤A', 2, 4000), iv(10, '店B', '2026/12/1', '2026/11/10', '白B', 1, 2000), iv(10, '店B', '2026/12/1', '2026/11/30', '泡C', 1, 3000), iv(10, '店B', '2026/12/1', '2026/11/15', '赤D', 1, 1500)],
    '2026/12/08',
  );
  assert.equal(r.matched, 3);
  assert.equal(r.provisional.length, 0);
  assert.deepEqual(r.onlyDelivery.map((l) => l.deliveryNo), ['2']);
  assert.deepEqual(r.onlyInvoice.map((l) => l.name), ['赤D']);
});

test('納品書：月の途中の都度請求があっても、残りは速報のまま', () => {
  const r = load([d(1, '店A', '2026/12/3', '赤A', 2, 4000), d(2, '店A', '2026/12/4', '白B', 1, 2000)], [iv(9, '店A', '2026/12/5', '2026/12/3', '赤A', 2, 4000)], '2026/12/08');
  assert.deepEqual(r.provisional.map((l) => l.deliveryNo), ['2']);
});

const buy = (o) => ({ supplier: '株式会社 仕入先B', docType: '納品書', date: '2026-12-5', slipNo: '00512', net: 3000, tax: 300, total: 3300, status: '確定', lines: [{ name: '赤A', qty: 2, amount: 3000 }], ...o });
test('仕入：検算', () => {
  const [ok, ng, incl] = parsePurchaseJson(JSON.stringify({ purchases: [buy(), buy({ tax: 200 }), buy({ lines: [{ name: 'x', qty: 1, amount: 3300 }] })] }));
  assert.deepEqual(checkPurchase(ok), []);
  assert.equal(ok.date, '2026/12/05');
  assert.equal(checkPurchase(ng).length, 1);
  assert.match(checkPurchase(incl)[0], /税込/);
});

test('仕入：請求書と納品書を二重に数えず、区分は納品書のものを残す', () => {
  const docs = parsePurchaseJson(JSON.stringify([
    buy({ lines: [{ name: '赤A', qty: 2, amount: 3000, use: '取り寄せ' }] }),
    buy({ slipNo: '600', net: 1000, tax: 100, total: 1100, lines: [] }),
    buy({ slipNo: '700', net: 500, tax: 50, total: 550, lines: [] }),
    buy({ supplier: '仕入先B', docType: '請求書', slipNo: 'S12', date: '2026-12-31', net: 4200, tax: 420, total: 4620,
      lines: [{ name: '赤A', qty: 2, amount: 3000, slipNo: '512', date: '2026-12-05' }, { name: '白', qty: 1, amount: 1200, slipNo: '600', date: '2026-12-06' }] }),
  ]));
  const r = effectivePurchases(docs);
  assert.equal(r.items.reduce((s, x) => s + x.amount, 0), 4700);
  assert.equal(r.items.find((x) => x.name === '赤A').use, '取り寄せ');
  assert.equal(r.matched, 1);
  assert.deepEqual(r.diffs.map((x) => x.kind).sort(), ['請求書にない納品書', '金額が違う'].sort());
});

test('仕入：確認待ちは数えない', () => {
  assert.equal(effectivePurchases(parsePurchaseJson(JSON.stringify([buy({ status: '確認待ち' })]))).items.length, 0);
});

test('取り寄せ候補：2週間以内・同じ本数・似た名前だけ', () => {
  const line = { date: '2026/12/05', name: 'カンティーナ・テスト バローロ 2020', qty: 2, amount: 8000 };
  const s = { date: '2026/12/10', name: 'テスト/バローロ VT20', bottles: 2, customer: '店X' };
  assert.equal(orderedFor(line, [s], { min: 0.5 })?.customer, '店X');
  assert.equal(orderedFor(line, [{ ...s, bottles: 3 }], { min: 0.5 }), null);
  assert.equal(orderedFor(line, [{ ...s, date: '2026/12/25' }], { min: 0.5 }), null);
  assert.equal(orderedFor(line, [{ ...s, name: '別の生産者/シャルドネ' }], { min: 0.5 }), null);
});

test('取り寄せ候補：0円のおまけは、同じ伝票・同じ品名なら本数に足して探し、単独では候補にしない', () => {
  const line = { date: '2026/12/05', name: 'テスト/プロセッコ', qty: 11, amount: 11000, slipNo: 'A1' };
  const free = { ...line, qty: 1, amount: 0 };
  const sale = (bottles) => [{ date: '2026/12/07', name: 'テスト/プロセッコ', bottles, customer: '店X' }];
  const siblings = [line, free];
  assert.equal(orderedFor(line, sale(12), { siblings })?.customer, '店X');
  assert.equal(orderedFor(line, sale(11), { siblings })?.customer, '店X');
  assert.equal(orderedFor(line, sale(12)), null);
  assert.equal(orderedFor(line, sale(12), { siblings: [line, { ...free, slipNo: 'B2' }] }), null);
  assert.equal(orderedFor(free, sale(1), { siblings }), null);
});

test('今月：取り込んだ最後の日までで比べ、途中はタノムだけで比べる', () => {
  const s = (date, amount, source = 'tanomu') => ({ date, amount, source });
  const r = monthProgress([s('2026/12/02', 100), s('2026/12/07', 50), s('2026/12/20', 999), s('2026/11/05', 80), s('2026/11/08', 70), s('2026/11/03', 1000, 'infomart')], [{ date: '2026/12/05', amount: 30, use: '在庫用' }, { date: '2026/12/05', amount: 5, use: '直送' }], '2026/12', '2026/12/08');
  assert.equal(r.sales, 150);
  assert.equal(r.day, 7);
  assert.equal(r.tanomuOnly, true);
  assert.equal(r.salesPrev, 80);
  assert.equal(r.salesLastYear, null);
  assert.equal(r.purchases, 35);
  assert.equal(r.stockPrev, null);
  assert.equal(addMonths('2026/01', -1), '2025/12');
});

test('スタイル', () => {
  assert.equal(styleFromCategories(['002', '011']), '白');
  assert.equal(styleFromCategories(['004', '18']), 'シャンパーニュ');
  assert.equal(typeOfStyle('ペットナット'), '泡');
  assert.equal(countryOf('🇮🇹☘️テスト'), 'イタリア');
  assert.deepEqual(makesOf('🇮🇹☘️テスト'), ['ビオロジック']);
  assert.equal(yearOf('2026/03/31', 'fiscal'), 2025);
  assert.equal(monthsOf(2026, 'fiscal').at(-1), '2027/03');
  const m = monthlyMix([{ date: '2026/12/01', key: 'a', name: 'a', qty: 2, amount: 10 }], () => ({ group: '酒類', kind: '果実酒', style: '赤' }));
  assert.deepEqual(m.get('2026/12').types['赤'], { sales: 10, bottles: 2 });
});
