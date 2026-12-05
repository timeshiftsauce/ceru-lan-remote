import { toByteArray } from 'base64-js'
import { gunzipSync, strFromU8 } from 'fflate'
import { PAGE_GZIP_BASE64 } from './mobile-page.js'

/** 伴屏播放页（Vant + Vue 单文件应用，构建期嵌入）。 */
let html
export function renderPage() {
  return html ??= strFromU8(gunzipSync(toByteArray(PAGE_GZIP_BASE64)))
}
