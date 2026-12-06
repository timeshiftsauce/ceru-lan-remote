export const displayDefaults = {
  translation: false, romanization: false, blur: 'auto',
  immersive: false, spring: true, autoHide: true, leftPanel: true,
  pauseCover: true, backgroundMotion: true, renderer: 'mesh',
}

export function validDisplay(key, value) {
  if (key === 'renderer') return ['mesh', 'pixi', 'isolation', 'titanium'].includes(value)
  if (key === 'blur' && value === 'auto') return true
  return Object.hasOwn(displayDefaults, key) && typeof value === 'boolean'
}

export function loadDisplay(saved) {
  const result = { ...displayDefaults }
  for (const key of Object.keys(result)) {
    if (validDisplay(key, saved?.[key])) result[key] = saved[key]
  }
  return result
}
