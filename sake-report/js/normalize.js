// 商品名の正規化。
// タノムの請求書PDFでは国旗などの絵文字が別の文字（例: 🇮🇹 → U+101EE U+101F9）に
// 化けて入っているため、BMP外の文字と記号類はまとめて取り除く。

export function stripSymbols(s) {
  return [...s]
    .filter((c) => {
      const cp = c.codePointAt(0);
      if (cp > 0xffff) return false; // 絵文字・化けた国旗など
      if (cp >= 0x2190 && cp <= 0x2bff) return false; // ☘ ★ 矢印など
      if (cp === 0xfe0f || cp === 0x200d || cp === 0xfffd || cp === 0x25a1) return false;
      return true;
    })
    .join('');
}

// 表示用の商品名（記号・キャンペーン表記を除いて整形）
export function cleanName(raw) {
  return stripSymbols(raw)
    .replace(/【[^】]*】/g, '')
    .replace(/[\s　]+/g, ' ')
    .trim();
}

// 照合用キー（表記ゆれを吸収）
export function nameKey(raw) {
  return stripSymbols(raw.normalize('NFKC'))
    .replace(/【[^】]*】/g, '')
    .replace(/[\s　]/g, '')
    .replace(/[“”"'‘’「」『』]/g, '')
    .toLowerCase();
}

// ヴィンテージ表記（VT22 / 2022 / '23 / 24-25 / NV / BackVT21）や【】注記を無視した照合キー。
// 同じ銘柄の年違いは容量・品目が同じなので、数量集計上は同一商品として扱ってよい。
// タノムの期間限定表記（賞味期限の日付「26/8/7」や「1本¥300-」）も無視するので、
// 表記を変えて登録し直された商品も同じ商品として扱える。
export function looseKey(raw) {
  return nameKey(raw)
    .replace(/\d{2}\/\d{1,2}\/\d{1,2}(\d*本¥[\d,]+-?)?/g, '')
    .replace(/\d+本¥[\d,]+-?/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/(back)?vt\.?\d{2,4}(\/\d{2,4})?/g, '')
    .replace(/[‘'’]\d{2}/g, '')
    .replace(/(19|20)\d{2}([\/\-](19|20)?\d{2})?/g, '')
    .replace(/(?<![a-z])nv(?![a-z])/g, '')
    .replace(/[・\/\-–_.,]/g, '');
}

// 「NL1-1 / 商品名」形式の商品コードを分離
export function splitCode(text) {
  const m = text.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*\/\s*(.+)$/s);
  if (m) return { code: m[1], name: m[2] };
  return { code: '', name: text };
}
