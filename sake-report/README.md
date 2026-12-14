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
| 今月 | 売上（請求＋まだ請求されていない納品書）と仕入の累計、前月・前年の同じ時点、週ごと（1〜7日、8〜14日…）の売上と仕入、確認待ち |
| 分析 | 何を仕入れ、何を売るかを決める画面。タイプ別の売上と在庫のつり合い、動いていない在庫、打ち分け、商品・取引先の上位、月別の集計（容量区分／酒類品目／種類）と内訳、CSV保存 |
| 酒税 | 年度のチェック、国税庁の報告書の形の表 |
| 取込 | 売上（タノムの請求・納品書、インフォマートの請求明細）と照合／仕入（読み取り結果の確認、請求書との照合） |
| 管理 | 商品（未登録・マスタ・商品CSV）／取引先の区分／設定（使い方・アカウント・メンバー・バックアップ） |

## 開発

```bash
cd /Users/kokubunkyoutarou/Development/ca.del.k && npm install
```

エミュレータ（要Java: `brew install openjdk@21`）:

```bash
cd /Users/kokubunkyoutarou/Development/ca.del.k && JAVA_HOME=/opt/homebrew/opt/openjdk@21 npx firebase emulators:start --only auth,firestore,storage --project demo-cadelk
```

別ターミナルで `python3 -m http.server 8765` を実行し、http://localhost:8765/sake-report/?emu を開く（`?emu` でエミュレータに接続）。

読み取り・照合・集計のテスト：`npm test`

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
| `js/infomart.js` | インフォマートの請求明細CSV・商品マスタCSV |
| `js/deliveries.js` | タノムの納品書CSV（速報）と請求の照合 |
| `js/purchases.js` | 仕入の読み取り結果、検算、自動保存の判定、納品書と請求書の照合 |
| `js/style.js`・`js/mix.js` | ワインのタイプ（タノムのカテゴリ。なければ商品名から推測）・造り・国、打ち分けと在庫の集計。在庫は商品CSVを取り込んだ日ごとに `stocks/{日付}` に残す |
| `js/originals.js`・`js/zip.js` | 仕入の原本（Firebase Storage）の保存・表示、まとめてダウンロードのZIP |
| `js/progress.js` | 今月の累計と同じ時点の比較 |
| `js/derived.js`・`js/view-*.js` | 計算結果のまとめと、今月・分析・仕入の画面 |

## 仕入の読み取り結果（JSON）

「取込」→「仕入」でファイルを選ぶか、貼り付けて取り込む形。金額は円、`lines` の `amount` は税抜。値引きはマイナスの行、入金・振込・繰越は入れない。`qty` は本数（ケース×入数＋バラ）。
請求書は、明細ごとに元の納品書の `slipNo` と `date` を付ける（納品書の消込に使う）。

### 納品書の消込（`effectivePurchases`）

納品書は請求書が届くまでの速報、請求書が最終。二重に数えない。消込の結果は保存せず、書類から毎回計算する。

- 同じ仕入先で伝票番号が同じ納品書を消し込む。金額が違えば請求書の金額で数え、確認の一覧に出す
- 番号が合わないもの（タノムの発注番号など）は、同じ仕入先・同じ税抜額で日付の差が14日以内の伝票で消し込む。請求日より後の納品書は対象外
- 締めの請求書（月末の日付か、伝票が2つ以上）が届いた期間の納品書は、請求書になければ数えず「請求書にない」と出す。次の請求書に載っていれば、そのときに数える
- どれにも当たらない納品書は「請求待ち」で、納品書の金額で数える

```json
{ "purchases": [ { "supplier": "仕入先A", "docType": "納品書", "date": "2026-12-05", "slipNo": "00123",
  "net": 12000, "tax": 1200, "total": 13200, "file": "a.pdf",
  "lines": [ { "name": "赤ワインA 2023", "qty": 6, "unitPrice": 2000, "amount": 12000 } ] } ] }
```

`file` は原本のファイル名。取り込む前に「原本（PDF・写真）を選ぶ」（`#purchase-originals`）で原本を選んでおくと、`file` と同じ名前のファイルを原本として保存する（1つのファイルに書類が複数あれば、同じ原本を付ける）。

### 原本（Firebase Storage）

- 置き場所は `stores/{店舗}/originals/{SHA-256}.{拡張子}`。書類には `original`（path・元の名前・種類・大きさ・ハッシュ）を残す。ルールは `storage.rules`：メンバーだけ読める・置ける、上書きと削除はできない（付け直すと別のファイルとして増え、書類の `original` だけ変わる）。PDFか画像で20MB未満
- 保存済みと同じ書類・確認待ちにある書類で原本がまだないものには、取込のときに原本だけ付ける（あとから原本を入れ直すとき用）
- 「保存済みの仕入」は請求書と納品書のタブに分かれる。行のボタンで1件ずつ、または期間を選んでZIP（月のフォルダ・`日付_仕入先_種類_伝票番号` の名前・一覧.csv）でまとめて取り出せる。請求書のタブは金額を税抜・税込で切り替えられる（税込は請求書の合計 `total` をそのまま使い、税率から計算しない。納品書は税抜だけ）。ZIPと一覧表に入るのは開いているタブの種類だけ（確定申告には請求書だけを使うため）。ZIP はブラウザで作るので、バケットに CORS の設定（`cors.json`）が要る
- Blaze プランが要る（米国リージョンのバケットなら 5GB まで無料）。公開は `npx firebase deploy --only hosting,storage --project cadelk-sake-report`
- メンバーかどうかを Firestore で見るため、Storage のサービスアカウント（`service-{プロジェクト番号}@gcp-sa-firebasestorage.iam.gserviceaccount.com`）に `roles/firebaserules.firestoreServiceAgent` が要る。`firebase deploy` はルールの中身が変わったときだけ付けるか聞く（`--non-interactive` では付かず、原本の保存が「権限がありません」になる）。付いていなければ Cloud Shell で `gcloud projects add-iam-policy-binding {プロジェクト} --member=serviceAccount:{上のアカウント} --role=roles/firebaserules.firestoreServiceAgent`
- CORS（初回だけ。設定済み）：Cloud Shell で `cors.json` を作り `gcloud storage buckets update gs://{バケット} --cors-file=cors.json`

### 自動の取込（ブラウザ操作）

1. 「取込」→「仕入」を開き、`#purchase-auto`（問題のない書類は自動で保存する。既定はオフ）にチェックを入れる
2. 原本を `#purchase-originals` に渡す（file_upload。JSON の `file` と同じ名前のファイル）
3. `#purchase-paste` に JSON を入れて `#purchase-paste-ok` を押す
4. `#purchase-message` の `data-state` が `working` から `done`（失敗があれば `error`）になるのを待ち、本文を読む。件数は `data-saved`・`data-waiting`・`data-skipped`・`data-originals`（原本を付けた数）、理由は本文の各行

自動で保存するのは次をすべて満たす書類だけ（`planImport`）。ほかは「確認待ち」に残る。

- 税抜＋消費税＝合計、明細の合計＝税抜（明細も消費税もない書類は検算できないので対象外）
- 保存したことがある仕入先
- 同じ仕入先・種類・伝票番号の書類がない（番号のない書類は、同じ日の書類もない）

保存済みと同じ書類は取り込まない。確認待ちにある書類は、自動のときは上書きしない。同じ内容を2回入れても増えない。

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

- 在庫の増減の計算（在庫はタノムの商品CSVの数をそのまま使う）
- iPhoneでは「共有」から直接取り込めないため、PDFを「ファイル」に保存してから選ぶ
