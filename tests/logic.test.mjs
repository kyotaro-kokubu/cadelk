// 読み取り・照合・集計のテスト（すべて架空のデータ）
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInfomartCsv, isInfomartCsv, parseInfomartProductCsv, planInfomartProducts } from '../sake-report/js/infomart.js';
import { parseTanomuDeliveryCsv, isTanomuDeliveryCsv, matchDeliveries } from '../sake-report/js/deliveries.js';
import { parseTanomuCsv } from '../sake-report/js/csv-parser.js';
import { parsePurchaseJson, checkPurchase, effectivePurchases, planImport, normalizePurchase, originalFileName, downloadPeriods, downloadPlan, downloadCsv } from '../sake-report/js/purchases.js';
import { makeZip, crc32 } from '../sake-report/js/zip.js';
import { monthProgress, addMonths } from '../sake-report/js/progress.js';
import { styleFromCategories, typeOfStyle, guessStyle, countryOf, makesOf } from '../sake-report/js/style.js';
import { parseTanomuProductCsv, planMasterUpdate, stockOf } from '../sake-report/js/product-csv.js';
import { monthlyMix, monthsOf, stockBalance, yearOf } from '../sake-report/js/mix.js';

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
  // 月末の請求書が届いた月は請求書の金額だけ。請求書にない納品書（700）は数えず、差の一覧に出す
  assert.equal(r.items.reduce((s, x) => s + x.amount, 0), 4200);
  assert.equal(r.items.find((x) => x.name === '赤A').use, '取り寄せ');
  assert.equal(r.matched, 1);
  assert.deepEqual(r.diffs.map((x) => x.kind).sort(), ['請求書にない納品書', '金額が違う'].sort());
  assert.deepEqual(docs.slice(0, 3).map((p) => r.notes.get(p.id).state), ['消込済み', '金額が違う', '請求書にない']);
});

test('仕入の消込：番号が違っても同じ仕入先・金額・近い日付なら消し込む（タノムの発注書）', () => {
  const inv = (o) => buy({ docType: '請求書', slipNo: 'S1', date: '2026-12-31', net: 3000, lines: [{ name: '赤A', qty: 2, amount: 3000, slipNo: 'X9', date: '2026-12-12' }], ...o });
  const run = (...o) => {
    const docs = parsePurchaseJson(JSON.stringify(o));
    const r = effectivePurchases(docs);
    return { sum: r.items.reduce((s, x) => s + x.amount, 0), dates: r.items.map((x) => x.date), states: docs.filter((p) => p.docType === '納品書').map((p) => r.notes.get(p.id).state) };
  };
  // 発注日12/9 → 請求書の納品日12/12 で1回だけ数える
  assert.deepEqual(run(buy({ slipNo: '3864', date: '2026-12-09', tax: 0, total: 3000 }), inv()), { sum: 3000, dates: ['2026/12/12'], states: ['消込済み'] });
  // 同じ金額が2つあれば近い日付から1つずつ。残りは請求書にない
  assert.deepEqual(run(buy({ slipNo: '1', date: '2026-12-02' }), buy({ slipNo: '2', date: '2026-12-11' }), inv()).states, ['請求書にない', '消込済み']);
  // 別の仕入先・離れた日付は消し込まない
  assert.deepEqual(run(buy({ supplier: '仕入先C' }), inv()), { sum: 6000, dates: ['2026/12/12', '2026/12/05'], states: ['請求待ち'] });
  // 請求日より後の納品書は、同じ金額でも次の請求書の分
  assert.deepEqual(run(buy({ slipNo: '9', date: '2027-01-04' }), inv({ lines: [{ name: '赤A', qty: 2, amount: 3000, slipNo: 'X9', date: '2026-12-28' }] })).states, ['請求待ち']);
  // 請求書に納品日がなければ、請求の期間に入っていればよい（数える日は納品書のまま）
  assert.deepEqual(run(buy({ date: '2026-12-03' }), inv({ lines: [] })), { sum: 3000, dates: ['2026/12/03'], states: ['消込済み'] });
});

test('仕入の消込：請求書がまだ届いていない期間の納品書は請求待ちとして数える', () => {
  const inv = (o) => buy({ docType: '請求書', slipNo: 'S1', net: 1000, tax: 100, total: 1100, lines: [{ name: '白', qty: 1, amount: 1000, slipNo: '900' }], ...o });
  const state = (note, ...invs) => {
    const docs = parsePurchaseJson(JSON.stringify([buy(note), ...invs]));
    return effectivePurchases(docs).notes.get(docs[0].id).state;
  };
  assert.equal(state({ date: '2026-12-05' }, inv({ date: '2026-11-30' })), '請求待ち'); // 次の月
  assert.equal(state({ date: '2026-11-28' }, inv({ date: '2026-11-30' })), '請求書にない');
  assert.equal(state({ date: '2026-12-03' }, inv({ date: '2026-12-05' })), '請求待ち'); // 月の途中の都度請求
  assert.equal(state({ date: '2026-10-28' }, inv({ date: '2026-11-30' })), '請求待ち'); // 前の月の請求書がない
  const two = [{ name: 'a', qty: 1, amount: 400, slipNo: '901' }, { name: 'b', qty: 1, amount: 600, slipNo: '902' }];
  assert.equal(state({ date: '2026-10-25' }, inv({ date: '2026-11-20', lines: two })), '請求書にない'); // 20日締め
  assert.equal(state({ date: '2026-11-25' }, inv({ date: '2026-11-20', lines: two })), '請求待ち');
});

test('仕入：確認待ちは数えない', () => {
  assert.equal(effectivePurchases(parsePurchaseJson(JSON.stringify([buy({ status: '確認待ち' })]))).items.length, 0);
});

test('仕入の自動保存：検算・既知の仕入先・重複なしをすべて満たすものだけ', () => {
  const parse = (...o) => parsePurchaseJson(JSON.stringify(o.map((x) => buy({ status: undefined, ...x }))));
  const known = parsePurchaseJson(JSON.stringify([buy()]));
  const reasons = (o, existing = known) => planImport(parse(o), existing, true).waiting[0]?.reasons.join() ?? '';
  const ok = planImport(parse({ slipNo: '600', supplier: '仕入先B' }), known, true);
  assert.deepEqual([ok.save.length, ok.save[0].p.status, ok.save[0].p.autoSaved], [1, '確定', true]);
  assert.match(reasons({ slipNo: '600', tax: 200 }), /消費税が合計と合いません/);
  assert.match(reasons({ slipNo: '600', net: 2000, tax: 200, total: 2200 }), /明細の合計/);
  assert.match(reasons({ slipNo: '600', net: 3000, tax: 0, total: 3000, lines: [] }), /検算できない/);
  assert.match(reasons({ slipNo: '600', supplier: '仕入先C' }), /初めての仕入先/);
  assert.match(reasons({ slipNo: '600' }, known.map((p) => ({ ...p, status: '確認待ち' }))), /初めての仕入先/);
  assert.match(reasons({ slipNo: '' }), /同じ日の書類/);
  // 保存済みは取り込まない（番号の書き方が違っても、あとから番号を直した書類でも）。金額が違えば知らせる
  assert.match(planImport(parse({ slipNo: '512' }), known, true).skipped[0].reasons[0], /保存済みの書類と同じ/);
  assert.match(planImport(parse({ slipNo: '512' }), known.map((p) => ({ ...p, id: 'old' })), false).skipped[0].reasons[0], /保存済みの書類と同じ/);
  assert.match(planImport(parse({ total: 3301 }), known, true).skipped[0].reasons[0], /金額が違う/);
  // 同じ取込の中の重複は1件だけ保存
  const twice = planImport(parse({ slipNo: '600' }, { slipNo: '0600' }), known, true);
  assert.deepEqual([twice.save.length, twice.waiting.length, twice.skipped.length], [1, 0, 1]);
});

test('仕入の取込：自動でなければすべて確認待ち。確認待ちの書類は、自動のときだけ上書きしない', () => {
  const list = parsePurchaseJson(JSON.stringify([buy()]));
  const waiting = [{ ...list[0], id: 'old', status: '確認待ち' }];
  const manual = planImport(list, waiting, false);
  assert.deepEqual([manual.save.length, manual.waiting[0].p.id, manual.waiting[0].p.status, manual.waiting[0].kept], [0, 'old', '確認待ち', undefined]);
  assert.equal(planImport(list, waiting, true).waiting[0].kept, true);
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
  assert.equal(r.purchasesPrev, null);
  assert.equal(r.curves.purchases.at(-1), 35);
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

test('今月：週ごとの売上と仕入。未取込の週、インフォマートは別の行', () => {
  const s = (date, amount, source = 'tanomu') => ({ date, amount, source });
  const sales = [s('2026/11/07', 10), s('2026/11/08', 20), s('2026/11/30', 5), s('2026/11/20', 100, 'infomart'), s('2026/12/01', 7), s('2026/12/09', 8)];
  const w = monthProgress(sales, [{ date: '2026/12/16', amount: 30, use: '在庫用' }], '2026/12', '2026/12/16').weeks;
  assert.deepEqual(w.rows.map((r) => [r.from, r.to, r.state, r.until, r.sales, r.prev, r.purchases]), [
    [1, 7, 'in', null, 7, 10, 0], [8, 14, 'in', 9, 8, 20, 0], [15, 21, 'none', null, 0, 0, 30], [22, 28, 'future', null, 0, 0, null], [29, 31, 'future', null, 0, 5, null],
  ]);
  assert.deepEqual([w.infomart, w.total], [{ sales: 0, prev: 100 }, { sales: 15, prev: 135, purchases: 30 }]);
  assert.equal(monthProgress(sales, [], '2026/11', '2026/12/16').weeks.rows.at(-1).to, 30);
  assert.equal(monthProgress([s('2026/02/03', 1)], [], '2026/02', '2026/12/16').weeks.rows.length, 4);
});

test('タイプ：価格帯付きのカテゴリ、商品名からの推測、甘味果実酒はワイン以外', () => {
  assert.equal(styleFromCategories(['011', '白3500']), '白');
  assert.deepEqual(['テスト/キャンティ', 'テスト カベルネ・ソーヴィニヨン', 'テスト シャルドネ', 'テスト ロザート スプマンテ', 'テスト ブラン・ド・ブラン', 'テスト ヴィブランス', 'テスト ネグロアマーロ ビアンコ', 'テスト シードル', 'テスト ヴィンサント'].map(guessStyle),
    ['赤', '赤', '白', 'ロゼ泡', 'その他の泡', null, null, 'その他の泡', 'その他']);
  const type = (p) => [...monthlyMix([{ date: '2026/11/01', name: 'x', key: 'x', qty: 1, amount: 1 }], () => ({ id: 1, name: 'x', kind: '果実酒', ...p })).values()][0].types;
  assert.equal(type({ kind: '甘味果実酒' })['ワイン以外'].sales, 1);
  assert.equal(type({ name: 'テスト ロッソ' })['赤'].sales, 1);
  assert.equal(type({ name: 'テスト ロッソ', style: '白' })['白'].sales, 1);
  assert.equal(type({ name: 'テスト', style: 'その他' })['ワイン以外'].sales, 1);
});

test('在庫：商品CSVから残し、売上と並べ、動いていない商品を出す', () => {
  const items = parseTanomuProductCsv('商品コード,商品名,規格,単価,単価単位,注文単位,税区分,入数,在庫数,商品種別,カテゴリ\n,赤A,750ml,1000,本,本,10%,,6,通常商品,003\n,白B,750ml,2000,本,本,10%,,3,特価品,002\n,白C,750ml,2000,本,本,10%,,,通常商品,002\n,甘口D,750ml,900,本,本,10%,,4,通常商品,010');
  const st = stockOf(items);
  assert.deepEqual(st.map((x) => x.qty), [6, 3, 4]);
  const products = planMasterUpdate(items, []).creates.map((p, i) => ({ id: `p${i}`, ...p }));
  assert.equal(products[3].style, 'その他');
  const find = (l) => products.find((p) => p.keys.includes(l.key)) || null;
  const sold = [{ date: '2026/10/05', key: items[0].key, name: '赤A', qty: 2, amount: 2000 }, { date: '2026/06/05', key: items[1].key, name: '白B', qty: 1, amount: 2000 }];
  const b = stockBalance(st, sold, find, ['2026/09', '2026/10', '2026/11'], '2026/09/01');
  assert.deepEqual([b.types.赤, b.types.白], [{ sales: 2000, bottles: 2, stock: 6, value: 6000 }, { sales: 0, bottles: 0, stock: 3, value: 6000 }]);
  assert.equal(b.all.stock, 9);
  assert.deepEqual(b.idle.map((x) => [x.name, x.sale, x.last]), [['白B', '特価品', '2026/06/05']]);
});

test('原本：手で直しても原本は残り、再取込でも消えない。保存済みと同じ書類は原本を付ける先として返す', () => {
  const original = { path: 'stores/s/originals/' + 'a'.repeat(64) + '.pdf', name: 'a.pdf', ext: 'pdf' };
  const saved = normalizePurchase({ supplier: '甲', docType: '請求書', date: '2026/11/30', slipNo: '1', net: 100, tax: 10, total: 110, status: '確定', original });
  assert.deepEqual(normalizePurchase({ ...saved, net: 200 }).original, original);
  const again = parsePurchaseJson(JSON.stringify([{ supplier: '甲', docType: '請求書', date: '2026/11/30', slipNo: '1', net: 100, tax: 10, total: 110, file: 'a.pdf' }]));
  const plan = planImport(again, [saved], true);
  assert.equal(plan.skipped[0].dup, saved);
  const waiting = { ...saved, status: '確認待ち' };
  assert.deepEqual(planImport(again, [waiting], false).waiting[0].p.original, original);
  assert.equal(planImport(again, [waiting], true).waiting[0].src.file, 'a.pdf');
});

test('原本のダウンロード：名前、期間、同じ名前の番号、一覧表', () => {
  const base = { supplier: 'A/B 商店', docType: '請求書', slipNo: '12', status: '確定', net: 1000, tax: 100, total: 1100, lines: [] };
  const o = (x) => ({ path: 'p' + x, ext: 'jpg' });
  const list = [
    { ...base, date: '2026/11/30', original: o(1) },
    { ...base, date: '2026/11/30', original: o(2) },
    { ...base, date: '2026/10/31', supplier: '乙,"丙"', slipNo: '' },
    { ...base, date: '2025/12/31', original: o(3) },
    { ...base, date: '2026/11/01', status: '確認待ち', original: o(4) },
    { ...base, date: '2026/12/01', docType: '納品書', original: o(5) },
  ];
  assert.equal(originalFileName(list[0]), '2026-11-30_A_B 商店_請求書_12.jpg');
  assert.deepEqual(downloadPeriods(list, '請求書').map((x) => x.key), ['2026', '2026/11', '2026/10', '2025', '2025/12']);
  const plan = downloadPlan(list, '2026', '請求書');
  assert.deepEqual(plan.map((x) => x.path), ['', '2026-11/2026-11-30_A_B 商店_請求書_12.jpg', '2026-11/2026-11-30_A_B 商店_請求書_12(2).jpg']);
  assert.equal(downloadPlan(list, '2026/11', '請求書').length, 2);
  assert.deepEqual(downloadPeriods(list, '納品書').map((x) => x.key), ['2026', '2026/12']);
  assert.deepEqual(downloadPlan(list, '2026', '納品書').map((x) => x.path), ['2026-12/2026-12-01_A_B 商店_納品書_12.jpg']);
  const csv = downloadCsv(plan);
  assert.ok(csv.startsWith('﻿日付,仕入先,書類,伝票番号,税抜,消費税,合計,原本\r\n2026/10/31,"乙,""丙""",請求書,,1000,100,1100,（原本なし）\r\n'));
});

test('ZIP：中身・名前（UTF-8）・CRC を読める', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const enc = new TextEncoder();
  const blob = makeZip([{ name: '2026-11/請求書.pdf', data: enc.encode('%PDF-1.4 test') }, { name: '一覧.csv', data: enc.encode('a,b\r\n') }]);
  const dir = mkdtempSync(join(tmpdir(), 'zip-'));
  writeFileSync(join(dir, 't.zip'), Buffer.from(await blob.arrayBuffer()));
  // CRC の検査と展開（名前の UTF-8 の印を読む Python の zipfile で）
  execFileSync('python3', ['-I', '-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;z.extractall(sys.argv[2])', join(dir, 't.zip'), join(dir, 'out')]);
  assert.equal(readFileSync(join(dir, 'out', '2026-11', '請求書.pdf'), 'utf8'), '%PDF-1.4 test');
  assert.equal(readFileSync(join(dir, 'out', '一覧.csv'), 'utf8'), 'a,b\r\n');
});
