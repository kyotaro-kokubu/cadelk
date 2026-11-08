// 酒類の品目と、販売数量報告表の区分

export const KINDS = [
  '果実酒',
  '甘味果実酒',
  'ビール',
  '発泡酒',
  'スピリッツ',
  'リキュール',
  'ウイスキー',
  'ブランデー',
  '清酒',
  '焼酎',
  'その他の醸造酒',
  '酒類以外',
  '集計対象外',
];

// 送料・手数料など、商品ではない明細（数量・売上の集計から除く）
const NON_PRODUCT_RE = /^(送料|クール便|配送料|運賃|代引|手数料|振込手数料|値引|割引|調整)/;
export function isNonProductName(name) {
  return NON_PRODUCT_RE.test(String(name || '').trim());
}
export function isExcluded(line, product) {
  if (product) return product.kind === '集計対象外';
  return isNonProductName(line.name);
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

const SPIRITS = ['スピリッツ', 'ウイスキー', 'ブランデー', '焼酎'];

// 品目と容量から報告表の区分を決める
export function categoryFor(kind, volumeMl) {
  const v = Number(volumeMl) || 0;
  if (kind === '集計対象外') return '集計対象外';
  if (kind === '酒類以外') return 'ジュース';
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
  if (Number(taxRate) === 8 || /ビナグレ|ビネガー|ヴィネガー|バルサミコ|オイル|ジュース|ノンアル|モスト/.test(n)) kind = '酒類以外';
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
  if (isNonProductName(n)) kind = '集計対象外';

  return { volumeMl, kind, caseSize: 6 };
}

// 明細行の本数（ケース単位は入数を掛ける）
export function bottlesOf(line, product) {
  const q = Number(line.qty) || 0;
  if (/ケース|cs/i.test(line.unit || '')) return q * (Number(product?.caseSize) || 1);
  return q;
}
