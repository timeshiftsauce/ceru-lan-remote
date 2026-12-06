<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { BackgroundRender, MeshGradientRenderer, PixiRenderer, IsolationRenderer, TitaniumRenderer } from '@applemusic-like-lyrics/core'

const props = defineProps({ image: Object, playing: Boolean, visible: Boolean, kind: String })
const renderers = { mesh: MeshGradientRenderer, pixi: PixiRenderer, isolation: IsolationRenderer, titanium: TitaniumRenderer }
const surface = ref(null)
const ready = ref(false)
const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
let renderer
let unavailable = false
let loaded

function updateMotion() {
  if (!renderer) return
  if (props.visible && ready.value) {
    renderer.setStaticMode(!props.playing || Boolean(reduced?.matches))
    renderer.resume()
  } else renderer.pause()
}

watch(
  [surface, () => props.image, () => props.visible],
  async ([element, image, visible], _, onCleanup) => {
    if (!image) {
      loaded = undefined
      ready.value = false
    }
    if (!element || !image || !visible || unavailable || loaded === image) return
    let current = true
    onCleanup(() => {
      current = false
    })
    try {
      if (!renderer) {
        try {
          renderer = BackgroundRender.new(renderers[props.kind] || MeshGradientRenderer)
        } catch {
          unavailable = true
          return
        }
        renderer.setRenderScale(0.35)
        renderer.setFPS(24)
        element.appendChild(renderer.getElement())
      }
      loaded = undefined
      await renderer.setAlbum(image, false)
      if (!current) return
      loaded = image
      ready.value = true
      updateMotion()
    } catch {
      if (current) {
        loaded = undefined
        ready.value = false
      }
    }
  },
  { flush: 'post' },
)

watch([() => props.visible, () => props.playing, ready], updateMotion)
reduced?.addEventListener?.('change', updateMotion)
onBeforeUnmount(() => {
  reduced?.removeEventListener?.('change', updateMotion)
  renderer?.dispose()
})
</script>

<template>
  <div ref="surface" class="mesh" :class="{ ready }" />
</template>

<style scoped>
.mesh {
  position: absolute;
  z-index: 1;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  transition: opacity 650ms ease;
}
.mesh.ready {
  opacity: 1;
}
.mesh :deep(canvas) {
  display: block;
  width: 100%;
  height: 100%;
}
@media (prefers-reduced-motion: reduce) {
  .mesh {
    transition: none;
  }
}
</style>
