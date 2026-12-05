import { ref, watch } from 'vue'

export function useLyricControls(enabled) {
  const hidden = ref(false)
  const wakeTap = ref(false)
  const holdLyricLayout = ref(false)
  let idleTimer
  let touching = false
  let keyboard = false

  function schedule() {
    clearTimeout(idleTimer)
    if (!enabled.value || hidden.value || touching) return
    idleTimer = setTimeout(() => {
      if (!keyboard || !document.activeElement?.closest('.player :focus-visible')) hidden.value = true
    }, 5000)
  }

  function reveal() {
    hidden.value = false
    schedule()
  }

  function pointerDown(event) {
    wakeTap.value = hidden.value && Boolean(event.target.closest?.('#remote-lyrics'))
    // Keep the lyric viewport stable underneath the finger while AMLL handles the drag.
    holdLyricLayout.value = wakeTap.value
    hidden.value = false
    keyboard = false
    touching = true
    clearTimeout(idleTimer)
  }

  function pointerUp() {
    touching = false
    if (holdLyricLayout.value) requestAnimationFrame(() => {
      if (!touching) holdLyricLayout.value = false
    })
    schedule()
  }

  const events = {
    pointerdown: pointerDown, pointerup: pointerUp, pointercancel: pointerUp,
    pointermove: schedule, wheel: reveal, focusin: schedule, focusout: schedule,
    keydown() { keyboard = true; wakeTap.value = false; reveal() },
  }
  watch(enabled, (active, _, onCleanup) => {
    hidden.value = false
    wakeTap.value = false
    holdLyricLayout.value = false
    touching = false
    keyboard = false
    if (!active) return
    for (const [name, handler] of Object.entries(events)) window.addEventListener(name, handler, true)
    schedule()
    onCleanup(() => {
      clearTimeout(idleTimer)
      for (const [name, handler] of Object.entries(events)) window.removeEventListener(name, handler, true)
    })
  }, { immediate: true })
  return { hidden, wakeTap, holdLyricLayout }
}
