// 与插件 Logic 的 HTTP 服务通信，全部同源相对路径。
async function request(path, body, signal) {
  const init = { headers: {}, signal }
  if (body !== undefined) {
    init.method = 'POST'
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const res = await fetch(path, init)
  let data = {}
  try {
    data = await res.json()
  } catch {
    data = {}
  }
  if (!res.ok) throw Object.assign(new Error(data.error || '请求失败 ' + res.status), { httpStatus: res.status })
  return data
}

export const api = {
  outputs: () => request('/api/outputs'),
  outputSettings: () => request('/api/output-settings', {}),
  output: async body => {
    const abort = new AbortController()
    const timeout = setTimeout(() => abort.abort(), body.action === 'sync' ? 5000 : 22000)
    try { return await request('/api/output', body, abort.signal) }
    finally { clearTimeout(timeout) }
  },
  state: () => request('/api/state'),
  queue: (offset, limit, signal) => request('/api/queue?offset=' + offset + '&limit=' + limit, undefined, signal),
  lyrics: (track, signal) => request('/api/lyrics?track=' + track, undefined, signal),
  events: () => new EventSource('/api/events'),
  control: (action, value) => request('/api/control', { action, value }),
  hello: (origin) => request('/api/hello', { origin }),
}
