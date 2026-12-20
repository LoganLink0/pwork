// Canvas 等 CSS 变量不可达场景的令牌取值：运行时读 documentElement 的 CSS 变量，
// 与 tokens.css 的 primitive 层保持唯一出处（新增品牌相关绘制先来这里取色）。
export function cssVar(name: string, fallback = '#000000'): string {
  if (typeof window === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}
