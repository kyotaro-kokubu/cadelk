# 販売数量集計（Ca' del K）

タノムの請求書PDFを読み込み、酒類販売数量報告書用の月別集計（本数・リットル・売上）を出すPWA。
Googleログインで使い、データは店舗（マスタアカウント）単位でクラウド（Firebase）に保存・共有する。

## しくみ

- **ログイン**：Firebase Authentication（Google）
- **データ**：Cloud Firestore。`stores/{店舗}` の下に商品マスタ・請求書を保存。端末にもキャッシュされ、オフラインでも使える
- **参加方法**：オーナーが「管理」→「設定」で招待コード（8文字・1回限り・7日間有効）を発行 → スタッフがGoogleでログインしてコードを入力
- **権限**：`firestore.rules`。店舗のメンバー以外は読み書き不可。招待コードなしでは参加不可。テストは `tests/rules.test.mjs`
- **公開**：Firebase Hosting（`firebase.json` の `hosting.public` が `sake-report/`）

## 画面

スマホは下タブ、PC（幅900px以上）は左メニュー。配色は常にライト。

| 画面 | 中身 |
|---|---|
| 今月 | 準備中（確認待ちの件数のみ） |
| 分析 | 月別の集計（容量区分／酒類品目／種類）と内訳、CSV保存 |
| 酒税 | 年度のチェック、国税庁の報告書の形の表 |
| 取込 | 請求書の取込、取込済みの一覧、請求額との照合 |
| 管理 | 商品（未登録・マスタ・商品CSV）／取引先の区分／設定（使い方・アカウント・メンバー・バックアップ） |

## 開発

```bash
cd /Users/kokubunkyoutarou/Development/ca.del.k && npm install
```

エミュレータ（要Java: `brew install openjdk@21`）:

```bash
cd /Users/kokubunkyoutarou/Development/ca.del.k && JAVA_HOME=/opt/homebrew/opt/openjdk@21 npx firebase emulators:start --only auth,firestore --project demo-cadelk
```

別ターミナルで `python3 -m http.server 8765` を実行し、http://localhost:8765/sake-report/?emu を開く（`?emu` でエミュレータに接続）。

セキュリティルールのテスト（エミュレータ起動中）:

```bash
cd /Users/kokubunkyoutarou/Development/ca.del.k && npm run test:rules
```

## 構成

| ファイル | 役割 |
|---|---|
| `js/firebase-config.js` | Firebaseプロジェクトの設定値（公開情報） |
| `js/firebase.js` | 初期化・Googleログイン |
| `js/account.js` | 店舗作成・招待コード・メンバー |
| `js/cloud-store.js` | 商品マスタ・請求書の同期（Firestore） |
| `js/invoice-parser.js` | 請求書PDF → 明細（pdf.js の文字座標から表の列を判定） |
| `js/normalize.js` | 商品名の正規化（化けた国旗絵文字・【キャンペーン】表記を除去） |
| `js/master.js` | 商品の種類（酒類／ノンアル飲料／食品／その他／送料・手数料）、酒類16品目、集計表区分、容量の推測、ケース→本数換算 |
| `js/aggregate.js` | 年度（4月〜翌3月）の月別集計（取引日／請求日）、国税庁の報告書の形の表 |
| `js/local-store.js` | 旧バージョン（端末内保存）のデータ読み出し・移行用 |
| `js/csv-parser.js` | タノムの請求CSV → 請求書・明細 |

## 商品マスタの初期データ

タノムの商品一覧（発注側画面、2026-11-08取得、546件）から作成し、Firestore の `seeds/tanomu` に登録してある。
元ファイルは `seed/tanomu-products.json`（git管理外・非公開）。卸価格・在庫数は含めていない。
「リキュール・その他」等は商品ごとに酒税法の品目へ手で振り分けた。
店舗作成時に、作成者（管理者）の端末から店舗の商品マスタへ一度だけコピーされる。

## 管理者（店舗を作れるアカウント）

Firestore の `admins/{Googleアカウントのメール}` にドキュメントがあるアカウントだけが店舗を作成できる。
追加・削除は Firebase コンソールの Firestore 画面から行う（アプリからは書き込めない）。

## 入力元を増やすとき（タノムCSVなど）

CSVを `cloud-store.saveInvoice()` が受け取る形式（`invoiceNo, invoiceDate, customer, total, lines[]`）に変換する読み込み部分を追加すれば、商品マスタと集計はそのまま使える。

## 未対応・今後

- 在庫数・在庫金額（仕入データの取込が必要）
- iPhoneでは「共有」から直接取り込めないため、PDFを「ファイル」に保存してから選ぶ
