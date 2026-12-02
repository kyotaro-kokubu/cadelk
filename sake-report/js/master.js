// 酒類の品目（国税庁「酒類の販売数量等報告書」の行の順）
export const LIQUOR_KINDS = [
  '清酒',
  '合成清酒',
  '連続式蒸留焼酎',
  '単式蒸留焼酎',
  'みりん',
  'ビール',
  '果実酒',
  '甘味果実酒',
  'ウイスキー',
  'ブランデー',
  '原料用アルコール',
  '発泡酒',
  'その他の醸造酒',
  'スピリッツ',
  'リキュール',
  '雑酒',
];

// 商品の種類。酒類の報告に入るのは「酒類」だけ（ノンアル飲料は社内の表の「ジュース」行にだけ入る）
export const GROUPS = ['酒類', 'ノンアル飲料', '食品', 'その他の商品', '送料・手数料'];
export const NON_LIQUOR = GROUPS.slice(1);

// 送料・手数料など、商品ではない明細（数量・売上の集計から除く）
const NON_PRODUCT_RE = /^(送料|クール便|配送料|運賃|代引|手数料|振込手数料|値引|割引|調整)/;
export function isNonProductName(name) {
  return NON_PRODUCT_RE.test(String(name || '').trim());
}

// 商品の種類（以前の版で登録した商品は品目から判断する）
export function groupOf(p) {
  if (!p) return null;
  if (p.group) return p.group;
  if (p.kind === '酒類以外') return 'ノンアル飲料';
  if (p.kind === '集計対象外') return isNonProductName(p.name) ? '送料・手数料' : 'その他の商品';
  return '酒類';
}
// 明細の種類（未登録の商品は null。送料などは名前で判断）
export function groupOfLine(line, product) {
  if (product) return groupOf(product);
  return isNonProductName(line.name) ? '送料・手数料' : null;
}
// 酒類の品目（以前の「焼酎」は単式蒸留焼酎として扱う）
export function kindOf(p) {
  if (groupOf(p) !== '酒類') return null;
  if (p.kind === '焼酎') return '単式蒸留焼酎';
  return LIQUOR_KINDS.includes(p.kind) ? p.kind : '果実酒';
}
// 一覧などに出す名前（酒類は品目、それ以外は種類）
export const labelOf = (p) => (groupOf(p) === '酒類' ? kindOf(p) : groupOf(p));

// 本数・リットルの集計（容量区分・酒類品目の表）に入れない明細か
export function isExcluded(line, product) {
  const g = groupOfLine(line, product);
  return g !== null && g !== '酒類' && g !== 'ノンアル飲料';
}

// 坂田さんのExcel表の行の並び
export const CATEGORY_ORDER = [
  '750ML',
  '3ℓ',
  'マグナム',
  '375ML',
  'ビール',
  'リキュール700ml',
  '蒸留酒500ml',
  '蒸留酒700ml',
  '蒸留酒1000ml',
  'ミニチュア200ml',
  'ジュース',
];

const SPIRITS = ['スピリッツ', 'ウイスキー', 'ブランデー', '連続式蒸留焼酎', '単式蒸留焼酎', '原料用アルコール'];

// 坂田さんの集計表の区分。product を渡す。酒類・ノンアル飲料以外は null（この表に入らない）
export function categoryFor(p) {
  const g = groupOf(p);
  if (g === 'ノンアル飲料') return 'ジュース';
  if (g !== '酒類') return null;
  const kind = kindOf(p);
  const v = Number(p.volumeMl) || 0;
  if (kind === 'ビール' || kind === '発泡酒') return 'ビール';
  if (kind === 'リキュール') return `リキュール${v}ml`;
  if (SPIRITS.includes(kind)) return `蒸留酒${v}ml`;
  if (v === 750) return '750ML';
  if (v === 1500) return 'マグナム';
  if (v === 3000) return '3ℓ';
  if (v === 375) return '375ML';
  if (v > 0 && v <= 200) return 'ミニチュア200ml';
  return `その他${v}ml`;
}

// 商品名から容量・品目を推測（新規登録時の初期値）
// taxRate: 酒類は必ず10%。8%（軽減税率）の明細は飲食料品＝酒類以外
export function guessProduct(name, specMl, taxRate) {
  const n = name.normalize('NFKC');
  let volumeMl = 750;
  if (specMl) volumeMl = specMl; // CSVの「規格」があればそれを使う
  else if (/1\.5\s*[ℓlL]|マグナム|1500\s*ml/i.test(n)) volumeMl = 1500;
  else if (/(^|[^\d.])3\s*[ℓlL]|BIB|バッグ・?イン・?ボックス|3000\s*ml/i.test(n)) volumeMl = 3000;
  else if (/375\s*ml|ハーフ/i.test(n)) volumeMl = 375;
  else if (/200\s*ml|ミニ/i.test(n)) volumeMl = 200;

  let kind = '果実酒';
  let group = '酒類';
  if (/ビナグレ|ビネガー|ヴィネガー|バルサミコ|オイル|ハーブ|バジル|はちみつ|蜂蜜|ジャム|パスタ|チーズ|サラミ|生ハム|塩/.test(n)) group = '食品';
  else if (Number(taxRate) === 8 || /ジュース|ノンアル|モスト|0\.0(?!\d)/.test(n)) group = 'ノンアル飲料';
  else if (/シードル|シードラ|サイダー|ポワレ/.test(n)) kind = '果実酒'; // シードルは酒税法上の果実酒
  else if (/ビール|IPA|ペール・?エール|ラガー|ピルスナー|エストレージャ|ダブルモルト|ダムレモン/i.test(n) || volumeMl === 330)
    kind = 'ビール';
  else if (/ウイスキー|ウィスキー/.test(n)) kind = 'ウイスキー';
  else if (/グラッパ|ブランデー|コニャック|オルホ|カルヴァドス/.test(n)) kind = 'ブランデー';
  // ジン・ラムは単語として現れる場合だけ（ジンファンデル、ムラムーラ等の誤判定を防ぐ）
  else if (/(^|[\s\/・(（])(ジン|ラム)(?![ァ-ヶー])|ウォッカ|テキーラ|メスカル/.test(n)) kind = 'スピリッツ';
  else if (/リキュール|リモンチェッロ|リモネッロ|(?<!ネグロ・?)アマーロ|ミルト|リクリツィア/.test(n)) kind = 'リキュール';
  else if (/フィノ|アモンティ|パロ・?コルタ|オロロソ|ペドロ・?ヒメネス|ペール・?クリーム|クリーム|マルサラ|ヴェルモット|ベルモット|ポート|シェリー|モスカテル|ラタフィア|Unusual/i.test(n))
    kind = '甘味果実酒';
  if (isNonProductName(n)) group = '送料・手数料';
  if (group !== '酒類') kind = null;

  return { volumeMl, kind, group, caseSize: 6 };
}

// 明細行の本数（ケース単位は入数を掛ける）
export function bottlesOf(line, product) {
  const q = Number(line.qty) || 0;
  if (/ケース|cs/i.test(line.unit || '')) return q * (Number(product?.caseSize) || 1);
  return q;
}
