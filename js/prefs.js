// 這台裝置自己的偏好（不同步）：localStorage 的 JSON 讀寫。鍵名都是 bp.<名稱>（舊版就是這樣，例如 bp.meds、bp.statsState）。
export function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}

export function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 空間不足或無痕模式 */ }
}
