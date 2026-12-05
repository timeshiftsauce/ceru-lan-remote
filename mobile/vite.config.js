import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { viteSingleFile } from 'vite-plugin-singlefile'

// 伴屏播放页会被打成单文件 HTML，再嵌进插件 JS，由插件内置的 HTTP 服务直接返回。
export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [vue(), viteSingleFile({ removeViteModuleLoader: true })],
  build: {
    target: 'es2018',
    cssCodeSplit: false,
    assetsInlineLimit: 1024 * 1024 * 8,
    chunkSizeWarningLimit: 2048,
    outDir: 'dist',
    emptyOutDir: true,
  },
})
