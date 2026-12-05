import { onScopeDispose, ref, watch } from 'vue'
import NoSleep from 'nosleep.js'

export function useLyricsWakeLock(lyricsActive) {
  const pageShown = ref(true)
  const hide = () => { pageShown.value = false }
  const show = () => { pageShown.value = true }
  window.addEventListener('pagehide', hide)
  window.addEventListener('pageshow', show)
  onScopeDispose(() => {
    window.removeEventListener('pagehide', hide)
    window.removeEventListener('pageshow', show)
  })

  watch(() => lyricsActive.value && pageShown.value, (active, _, onCleanup) => {
    if (!active) return
    let stopped = false
    let pending = false
    let lock
    // Manage native sentinels directly so a late grant can be released after closing lyrics.
    const fallback = navigator.wakeLock?.request ? null : new NoSleep()
    const video = fallback?.noSleepVideo
    if (video) {
      video.muted = true
      video.disablePictureInPicture = true
      video.disableRemotePlayback = true
      video.setAttribute('aria-hidden', 'true')
      video.className = 'lyrics-wake-video'
      document.body.prepend(video)
    }

    async function request() {
      if (stopped || pending || (lock && !lock.released) || (fallback?.isEnabled && !video?.paused)) return
      pending = true
      try {
        if (fallback) await fallback.enable()
        else {
          lock = await navigator.wakeLock.request('screen')
          if (stopped) await lock.release()
        }
      } catch {
        // Autoplay and power policies may require another tap after returning to the page.
      } finally {
        pending = false
      }
    }

    document.addEventListener('click', request, true)
    onCleanup(() => {
      stopped = true
      document.removeEventListener('click', request, true)
      fallback?.disable()
      video?.remove()
      lock?.release().catch(() => {})
    })
    void request()
  }, { immediate: true, flush: 'sync' })
}
