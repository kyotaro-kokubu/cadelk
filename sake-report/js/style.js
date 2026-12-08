// ワインのスタイル（タイプ・造り・国）。分析の「打ち分け」に使う

// タノムのカテゴリ番号 → 名前（商品CSVの「カテゴリ」列。番号は "002" と "18" の両方の書き方がある）
export const TANOMU_CATEGORIES = {
  2: '白', 3: '赤', 4: '白泡', 5: 'ロゼ', 6: 'オレンジ', 7: 'BIB', 8: 'マグナム', 9: 'ノンアル', 10: 'リキュール・その他',
  11: '造り（☘️ロジック/🌙ディナミ/📉So2少）', 16: 'ロゼ泡', 17: 'ペットナット', 18: 'シャンパーニュ', 19: 'ケース', 20: '赤微泡',
};

// 細かいタイプ。複数のカテゴリが付いた商品は、この並びで先に当たったものにする
export const STYLES = ['シャンパーニュ', 'ペットナット', 'ロゼ泡', '赤微泡', '白泡', 'その他の泡', 'オレンジ', 'ロゼ', '白', '赤'];

// 分析でのまとめ方。赤微泡を「泡」と「赤」のどちらに数えるかは坂田さんに確認中（今は泡）
const RED_FRIZZANTE = '泡';
export const TYPES = ['泡', '白', '赤', 'ロゼ', 'オレンジ'];
export const TYPE_COLORS = { 泡: '#9a7212', 白: '#d0b63c', 赤: '#8c2346', ロゼ: '#ea8fb0', オレンジ: '#cf5f12', タイプ未設定: '#b9adb1', ワイン以外: '#6f6468' };
export const NO_TYPE = 'タイプ未設定';
export const NOT_WINE = 'ワイン以外';
export const ALL_TYPES = [...TYPES, NO_TYPE, NOT_WINE];

export function typeOfStyle(style) {
  if (!style) return null;
  if (style === '赤微泡') return RED_FRIZZANTE;
  if (TYPES.includes(style)) return style;
  return STYLES.includes(style) ? '泡' : null;
}

export function styleFromCategories(cats) {
  const names = new Set((cats || []).map((c) => TANOMU_CATEGORIES[Number(c)]));
  return STYLES.find((s) => names.has(s)) || null;
}

// インフォマートの「食品小分類名」
export const INFOMART_STYLE = { 白ワイン: '白', 赤ワイン: '赤', スパークリングワイン: 'その他の泡' };

// 造り・国は商品名の絵文字から（国旗は地域コード2文字）
const MAKES = [['☘', 'ビオロジック'], ['🌙', 'ビオディナミ'], ['📉', 'SO2少量']];
export const makesOf = (rawName) => MAKES.filter(([e]) => String(rawName).includes(e)).map(([, n]) => n);
const COUNTRIES = { IT: 'イタリア', ES: 'スペイン', FR: 'フランス', AT: 'オーストリア', AU: 'オーストラリア', DE: 'ドイツ', US: 'アメリカ', ZA: '南アフリカ', NZ: 'ニュージーランド', JP: '日本', CL: 'チリ', PT: 'ポルトガル', AR: 'アルゼンチン' };
export function countryOf(rawName) {
  const m = String(rawName).match(/[\u{1F1E6}-\u{1F1FF}]{2}/u);
  if (!m) return null;
  const cc = [...m[0]].map((c) => String.fromCharCode(c.codePointAt(0) - 0x1f1e6 + 65)).join('');
  return COUNTRIES[cc] || cc;
}
