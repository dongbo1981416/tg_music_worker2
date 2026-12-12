// TG music bot - Cloudflare Worker version
// Webhook: POST /teleworker
// Secret: BOT_TOKEN (Cloudflare Worker secret, never commit it)

const SEARCH_API = 'https://a6f1e0516773f4d59.app.workbuddy.host/api/search'
const RESOLVE_API = 'https://a6f1e0516773f4d59.app.workbuddy.host/api/url'
const SHARECODE = 'FXDKTTSSVH'

function unesc(s) { return String(s || '').replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&nbsp;/g, ' ') }

function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

async function fetchTimeout(url, opts = {}, ms = 20000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

let lastDebug = ''
const BROWSER_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36' }

async function searchPrimary(keyword, page = 1) {
  const r = await fetchTimeout(SEARCH_API + '?kw=' + encodeURIComponent(keyword) + '&sharecode=' + SHARECODE, { headers: { ...BROWSER_HEADERS, Referer: 'https://a6f1e0516773f4d59.app.workbuddy.host/' } })
  const txt = await r.text()
  lastDebug = 'primary ' + r.status + ' len=' + txt.length
  const j = JSON.parse(txt)
  return ((j && j.songs) || []).map((s) => ({ name: s.name, singer: s.singer, src: '五源合一' })).slice((page-1)*10, page*10)
}

async function searchKuwo(keyword, page = 1) {
  const url = 'http://search.kuwo.cn/r.s?all=' + encodeURIComponent(keyword) + '&ft=music&itemset=web_2013&client=kt&pn=' + (page-1) + '&rn=10&rformat=json&encoding=utf8'
  const r = await fetchTimeout(url, { headers: BROWSER_HEADERS })
  const txt = await r.text()
  const j = JSON.parse(txt.replace(/'/g, '"'))
  return ((j && j.abslist) || []).map((s) => ({
    name: unesc(s.SONGNAME),
    singer: unesc(s.ARTIST),
    src: '酷我',
  })).filter((s) => s.name)
}

async function searchKugou(keyword, page = 1) {
  const url = 'http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=' + encodeURIComponent(keyword) + '&page=' + page + '&pagesize=10'
  const r = await fetchTimeout(url, { headers: BROWSER_HEADERS })
  const j = await r.json()
  return (((j.data || {}).info) || []).map((s) => ({ name: unesc(s.songname), singer: unesc(s.singername), src: '酷狗' })).filter((s) => s.name)
}

async function search(keyword, src = 'all', page = 1) {
  if (src === 'primary') return searchPrimary(keyword, page).catch(() => [])
  if (src === 'kuwo') return searchKuwo(keyword, page).catch(() => [])
  if (src === 'kugou') return searchKugou(keyword, page).catch(() => [])
  const results = await Promise.allSettled([searchPrimary(keyword, page), searchKuwo(keyword, page), searchKugou(keyword, page)])
  const seen = new Set()
  const merged = []
  const lists = results.map((r) => (r.status === 'fulfilled' ? r.value : []))
  for (let i = 0; merged.length < 10; i++) {
    let added = false
    for (const list of lists) {
      const s = list[i]
      if (!s) continue
      added = true
      const key = (s.name + '|' + s.singer).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(s)
      if (merged.length >= 10) break
    }
    if (!added) break
  }
  return merged
}

const SRC_NAMES = { all: '全部', primary: '五源合一', kuwo: '酷我', kugou: '酷狗' }

function listPayload(chatId, keyword, src, page, songs) {
  const list = songs.map((s, i) => (i + 1) + '. ' + s.name + ' — ' + s.singer + '【' + s.src + '】').join('\n')
  const btns = songs.map((_, i) => ({ text: String(i + 1), callback_data: 'song:' + i }))
  const rows = [btns.slice(0, 5), btns.slice(5, 10)].filter((r) => r.length)
  rows.push([
    { text: '⬅️ 上一页', callback_data: 'pg:' + src + ':' + Math.max(1, page - 1) },
    { text: '第' + page + '页', callback_data: 'noop' },
    { text: '下一页 ➡️', callback_data: 'pg:' + src + ':' + (page + 1) },
  ])
  rows.push(Object.keys(SRC_NAMES).map((k) => ({ text: (k === src ? '✅' : '') + SRC_NAMES[k], callback_data: 'pg:' + k + ':1' })))
  return {
    chat_id: chatId,
    text: '🎶 搜索「' + keyword + '」源:' + SRC_NAMES[src] + ' 页:' + page + '\n\n' + (list || '这一页没结果') + '\n\n👇 点数字选歌',
    reply_markup: { inline_keyboard: rows },
  }
}

async function resolvePrimary(song) {
  const r = await fetchTimeout(
    RESOLVE_API + '?name=' + encodeURIComponent(song.name) + '&singer=' + encodeURIComponent(song.singer) + '&sharecode=' + SHARECODE,
    { headers: BROWSER_HEADERS },
    25000
  )
  const j = await r.json()
  if (j && j.url && /^https?:\/\//i.test(j.url)) return { url: j.url, source: j.source || '五源合一' }
  return null
}

async function resolveMigu(song) {
  const q = encodeURIComponent(song.name + ' ' + song.singer)
  const r = await fetchTimeout('https://oiapi.net/api/MiGu_Music?msg=' + q + '&br=PQ&n=1', { headers: BROWSER_HEADERS })
  const j = await r.json()
  const u = (j.data && (j.data.url || j.data.musicUrl)) || j.url
  if (u && /^https?:\/\//i.test(u)) return { url: u, source: '咪咕音乐' }
  return null
}

async function resolveKuwo(song) {
  const q = encodeURIComponent(song.name + ' ' + song.singer)
  const url = 'http://search.kuwo.cn/r.s?all=' + q + '&ft=music&itemset=web_2013&client=kt&pn=0&rn=5&rformat=json&encoding=utf8'
  const r = await fetchTimeout(url, { headers: BROWSER_HEADERS })
  const j = JSON.parse((await r.text()).replace(/'/g, '"'))
  const first = ((j && j.abslist) || [])[0]
  const rid = first && String(first.MUSICRID || '').split('_').pop()
  if (rid) return { url: 'http://antiserver.kuwo.cn/anti.s?format=mp3&rid=' + rid + '&type=convert_url&response=res', source: '酷我音乐' }
  return null
}


// 墨澜聚合音源 v2.3.5 (LX) backends: kw via ikun/wwwweb, kg via xinghai/baiji
async function molanKuwo(song) {
  const q = encodeURIComponent(song.name + ' ' + song.singer)
  const url = 'http://search.kuwo.cn/r.s?all=' + q + '&ft=music&itemset=web_2013&client=kt&pn=0&rn=5&rformat=json&encoding=utf8'
  const r = await fetchTimeout(url, { headers: BROWSER_HEADERS }, 10000)
  const j = JSON.parse((await r.text()).replace(/'/g, '"'))
  const first = ((j && j.abslist) || [])[0]
  const rid = first && String(first.MUSICRID || '').split('_').pop()
  if (!rid) return null
  // kwstream hires 直链 (FLAC); Worker 内探活会失败, 直接返回
  const stream = 'http://175.27.166.236:8928/kwstream?id=' + rid + '&level=hires&stream=1'
  return { url: stream, source: '墨澜音源·酷我FLAC', ext: 'flac' }
  const res = await fetchTimeout('https://c.wwwweb.top/music/url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'lx-music-desktop/2.10.1', 'X-Api-Key': '' },
    body: JSON.stringify({ source: 'kw', musicId: rid, quality: '320k' }),
  }, 8000)
  const d = await res.json().catch(() => null)
  if (d && d.code === 200 && d.url) return { url: d.url, source: '墨澜音源·酷我' }
  return null
}

async function molanKugou(song) {
  const q = encodeURIComponent(song.name + ' ' + song.singer)
  const r = await fetchTimeout('http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=' + q + '&page=1&pagesize=5', { headers: BROWSER_HEADERS }, 10000)
  const j = await r.json()
  const first = (((j.data || {}).info) || [])[0]
  const hash = first && first.hash
  if (!hash) return null
  const tries = [
    'https://yy.zddyr.top/lx/api/?source=kg&quality=320k&mainHash=' + hash,
    'http://103.79.184.97/api/music/url?source=kg&songId=' + hash + '&quality=320k&key=MOLAN-BAIJI',
  ]
  for (const u of tries) {
    try {
      const res = await fetchTimeout(u, { headers: { 'User-Agent': 'Mozilla/5.0', 'X-Card-Key': 'MOLAN-BAIJI' } }, 8000)
      const d = await res.json().catch(() => null)
      const url = d && (d.url || (d.data && d.data.url))
      if (url && /^https?:\/\//i.test(url)) return { url, source: '墨澜音源·酷狗' }
    } catch (e) {}
  }
  return null
}

async function resolveMolan(song) {
  const results = await Promise.allSettled([molanKuwo(song), molanKugou(song)])
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) return r.value
  }
  return null
}

async function resolve(song) {
  // Prefer the source the song was listed under, then fall back to the others.
  let order = [resolvePrimary, resolveMigu, resolveKuwo, resolveMolan]
  if (song.src === '酷我') order = [resolveKuwo, resolvePrimary, resolveMigu, resolveMolan]
  else if (song.src === '酷狗') order = [resolveKuwo, resolveMigu, resolvePrimary, resolveMolan]
  for (const fn of order) {
    try {
      const r = await fn(song)
      if (r) return r
    } catch (e) {}
  }
  return null
}

// Stateless: recover the chosen song from the list message text itself,
// so no KV / database is needed.
function songFromListText(text, idx) {
  const lines = String(text || '').split('\n')
  for (const line of lines) {
    const m = line.match(/^(\d+)\.\s+(.+)\s+—\s+(.+)$/)
    if (m && parseInt(m[1], 10) === idx + 1) { const tag = m[3].match(/【([^】]*)】$/); return { name: m[2].trim(), singer: m[3].replace(/【[^】]*】$/, '').trim(), src: tag ? tag[1] : '' } }
  }
  return null
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (request.method !== 'POST') return new Response('tg-music-bot worker ok', { status: 200 })
    if (url.pathname !== '/teleworker' && url.pathname !== '/') return new Response('not found', { status: 404 })

    const token = (env && env.BOT_TOKEN) || globalThis.BOT_TOKEN
    const tg = async (method, payload) => {
      const r = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
      })
      return r.json().catch(() => ({}))
    }

    let body
    try {
      body = await request.json()
    } catch (e) {
      return new Response('bad json', { status: 200 })
    }

    try {
      if (body.callback_query) {
        const cb = body.callback_query
        const chatId = cb.message.chat.id
        await tg('answerCallbackQuery', { callback_query_id: cb.id, text: '解析中…' })
        if (cb.data === 'noop') return new Response('ok')
        const pgm = String(cb.data || '').match(/^pg:(all|primary|kuwo|kugou):(\d+)$/)
        if (pgm) {
          const hm = String(cb.message.text || '').match(/搜索「(.+?)」/)
          const keyword = hm ? hm[1] : ''
          const src = pgm[1]
          const page = Math.max(1, parseInt(pgm[2], 10))
          const songs = keyword ? await search(keyword, src, page) : []
          await tg('editMessageText', { ...listPayload(chatId, keyword, src, page, songs), message_id: cb.message.message_id })
          return new Response('ok')
        }
        const m = String(cb.data || '').match(/^song:(\d+)$/)
        if (!m) return new Response('ok')
        const song = songFromListText(cb.message.text, parseInt(m[1], 10))
        if (!song) {
          await tg('sendMessage', { chat_id: chatId, text: '结果已过期，请重新搜索' })
          return new Response('ok')
        }
        const r = await resolve(song)
        if (!r) {
          await tg('sendMessage', { chat_id: chatId, text: '暂时无法获取链接，换一首试试' })
          return new Response('ok')
        }
        let audioRes = null
        try {
          const ar = await fetchTimeout(r.url, { headers: BROWSER_HEADERS }, 60000)
          const blob = await ar.blob()
          if (ar.ok && blob.size > 10240 && blob.size < 49 * 1024 * 1024) {
            const form = new FormData()
            form.append('chat_id', String(chatId))
            form.append('audio', blob, song.name + ' - ' + song.singer + '.' + (r.ext || 'mp3'))
            form.append('title', song.name)
            form.append('performer', song.singer)
            form.append('caption', '🎵 ' + song.name + ' — ' + song.singer + '\n来源：' + r.source)
            const up = await fetch('https://api.telegram.org/bot' + token + '/sendAudio', { method: 'POST', body: form })
            audioRes = await up.json().catch(() => null)
          }
        } catch (e) {}
        if (!audioRes || !audioRes.ok) {
          audioRes = await tg('sendAudio', {
            chat_id: chatId,
            audio: r.url,
            title: song.name,
            performer: song.singer,
            caption: '🎵 ' + song.name + ' — ' + song.singer + '\n来源：' + r.source,
          })
        }
        if (!audioRes || !audioRes.ok) {
          await tg('sendMessage', {
            chat_id: chatId,
            parse_mode: 'HTML',
            text: '🎵 <b>' + esc(song.name) + '</b> — ' + esc(song.singer) + '\n来源：' + esc(r.source) + '\n\n<a href="' + esc(r.url) + '">▶️ 点击播放 / 下载</a>',
          })
        }
        if (!String(r.source).includes('墨澜')) {
          try {
            const molan = await resolveMolan(song)
            if (molan) {
              await tg('sendMessage', {
                chat_id: chatId,
                parse_mode: 'HTML',
                text: '🎧 墨澜音源 FLAC：<a href="' + esc(molan.url) + '">点击下载无损</a>',
              })
            }
          } catch (e) {}
        }
        return new Response('ok')
      }

      const msg = body.message
      if (!msg || !msg.text) return new Response('ok')
      const chatId = msg.chat.id
      let text = msg.text.trim()

      if (text === '/start' || text === '/help') {
        await tg('sendMessage', {
          chat_id: chatId,
          parse_mode: 'HTML',
          text: '🎵 <b>音乐机器人已就绪</b>\n\n直接发送 <b>歌名</b> 或 <b>歌手+歌名</b> 搜索，点数字选歌。\n\n/search 关键词 — 全部源搜索\n/kuwo 关键词 — 只搜酷我\n/kugou 关键词 — 只搜酷狗\n/netease 关键词 — 五源合一\n/status — 机器人状态',
        })
        return new Response('ok')
      }
      if (text === '/status') {
        await tg('sendMessage', { chat_id: chatId, text: '✅ 运行中\n源：五源合一 / 酷我 / 酷狗 / 咪咕 / 墨澜FLAC' })
        return new Response('ok')
      }
      let src = 'all'
      const cmdm = text.match(/^\/(search|music|kuwo|kugou|netease|qq)(@\w+)?\s*(.*)$/)
      if (cmdm) {
        src = { kuwo: 'kuwo', kugou: 'kugou', netease: 'primary', qq: 'primary' }[cmdm[1]] || 'all'
        text = (cmdm[3] || '').trim()
        if (!text) {
          await tg('sendMessage', { chat_id: chatId, text: '用法：/' + cmdm[1] + ' 歌名或歌手' })
          return new Response('ok')
        }
      } else if (text.startsWith('/')) {
        return new Response('ok')
      }

      const wait = await tg('sendMessage', { chat_id: chatId, text: '🔍 搜索中…' })
      const waitId = wait && wait.result && wait.result.message_id
      const songs = await search(text, src, 1)
      if (!songs.length) {
        if (waitId) await tg('editMessageText', { chat_id: chatId, message_id: waitId, text: '没找到相关歌曲，换个关键词\n' + lastDebug })
        return new Response('ok')
      }
      const payload = listPayload(chatId, text, src, 1, songs)
      if (waitId) await tg('editMessageText', { ...payload, message_id: waitId })
      else await tg('sendMessage', payload)
      return new Response('ok')
    } catch (e) {
      return new Response('ok')
    }
  },
}
