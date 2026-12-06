const MAX_LISTENERS = 4
const SYNC_INTERVAL_MS = 1500
// The desktop closes HTTP handlers at five minutes. End each SSE response
// cleanly first so EventSource can reopen it without a truncated chunk.
const STREAM_LIFETIME_MS = 240000

export function createStateFeed(readState, onState) {
  const listeners = new Map()
  const encoder = new TextEncoder()
  let latest = null
  let timer
  let reading
  let generation = 0

  function send(state) {
    if (latest && state.sampledAt < latest.sampledAt) return
    latest = state
    onState(state)
    if (!listeners.size) return
    const frame = encoder.encode('data: ' + JSON.stringify(state) + '\n\n')
    for (const stream of listeners.keys()) {
      if (stream.desiredSize > 0) stream.enqueue(frame)
    }
  }

  function update() {
    if (!reading) {
      const session = generation
      reading = readState()
        .then((state) => {
          if (session === generation) send(state)
        })
        .catch(() => {})
        .finally(() => {
          if (session === generation) reading = undefined
        })
    }
    return reading
  }

  function remove(stream) {
    clearTimeout(listeners.get(stream))
    listeners.delete(stream)
    if (!listeners.size) {
      clearInterval(timer)
      timer = undefined
    }
  }

  function open() {
    if (listeners.size >= MAX_LISTENERS) {
      return new Response(null, { status: 503 })
    }
    let subscription
    const body = new ReadableStream({
      start(stream) {
        subscription = stream
        listeners.set(stream, setTimeout(() => {
          remove(stream)
          stream.close()
        }, STREAM_LIFETIME_MS))
        stream.enqueue(encoder.encode('retry: 1200\n\n'))
        if (!timer) timer = setInterval(update, SYNC_INTERVAL_MS)
        void update()
      },
      cancel() {
        remove(subscription)
      },
    })
    return new Response(body, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
      },
    })
  }

  function close() {
    generation++
    reading = undefined
    latest = null
    for (const stream of listeners.keys()) {
      remove(stream)
      stream.close()
    }
    clearInterval(timer)
    timer = undefined
  }

  return { open, close, update, send, hasListeners: () => listeners.size > 0 }
}
