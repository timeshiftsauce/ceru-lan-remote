export function lyricAnnotations(line, showRomanization, showTranslation) {
  const ruby = line.romanizations?.[0]
  const timed = showRomanization ? new Map((ruby?.words || []).map(w => [w.startTimeMs, w.text])) : null
  const wordReadings = (line.words || []).map(w =>
    showRomanization ? w.romanization?.trim() || timed.get(w.startTimeMs)?.trim() || '' : '')
  return {
    wordReadings,
    romanLyric: showRomanization && !wordReadings.some(Boolean)
      ? ruby?.text || line.romanization || '' : '',
    translatedLyric: showTranslation ? line.translations?.[0]?.text || line.translation || '' : '',
  }
}
