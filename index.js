// TG music bot - Cloudflare Worker version
// Webhook: POST /teleworker
// Secret: BOT_TOKEN (Cloudflare Worker secret, never commit it)

const SEARCH_API = 'https://a6f1e0516773f4d59.app.workbuddy.host/api/search'
const RESOLVE_API = 'https://a6f1e0516773f4d59.app.workbuddy.host/api/url'
const SHARECODE = 'FXDKTTSSVH'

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
async function search(keyword) {
  try {
    const r = await fetchTimeout(SEARCH_API + '?kw=' + encodeURIComponent(keyword) + '&sharecode=' + SHARECODE, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', 'Referer': 'https://a6f1e0516773f4d59.app.workbuddy.host/' } })
    const txt = await r.text()
    lastDebug = 'primary ' + r.status + ' len=' + txt.length + ' ' + txt.slice(0, 120)
    const j = JSON.parse(txt)
    if (j && Array.isArray(j.songs) && j.songs.length) return j.songs.slice(0, 8)
  } catch (e) { lastDebug = 'primary err ' + String(e) }
  try {
    const url = 'https://music.163.com/api/search/get/web?s=' + encodeURIComponent(keyword) + '&type=1&offset=0&limit=8'
    const r = await fetchTimeout(url, { headers: { Referer: 'https://music.163.com', Cookie: 'appver=2.0.2' } })
    const j = await r.json()
    return ((j.result && j.result.songs) || []).map((s) => ({
      name: s.name,
      singer: (s.artists || []).map((a) => a.name).join('/'),
      id: s.id,
    }))
  } catch (e) {}
  return []
}

async function resolve(song) {
  try {
    const r = await fetchTimeout(
      RESOLVE_API + '?name=' + encodeURIComponent(song.name) + '&singer=' + encodeURIComponent(song.singer) + '&sharecode=' + SHARECODE,
      {},
      25000
    )
    const j = await r.json()
    if (j && j.url && /^https?:\/\//i.test(j.url)) return { url: j.url, source: j.source || '五源合一' }
  } catch (e) {}
  const q = encodeURIComponent(song.name + ' ' + song.singer)
  const apis = [
    { url: 'https://oiapi.net/api/MiGu_Music?msg=' + q + '&br=PQ&n=1', src: '咪咕音乐' },
    { url: 'https://oiapi.net/api/Music_163?msg=' + q + '&quality=128', src: '网易云' },
  ]
  for (const a of apis) {
    try {
      const r = await fetchTimeout(a.url)
      const j = await r.json()
      const u = (j.data && (j.data.url || j.data.musicUrl)) || j.url
      if (u && /^https?:\/\//i.test(u)) return { url: u, source: a.src }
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
    if (m && parseInt(m[1], 10) === idx + 1) return { name: m[2].trim(), singer: m[3].trim() }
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
        const audioRes = await tg('sendAudio', {
          chat_id: chatId,
          audio: r.url,
          title: song.name,
          performer: song.singer,
          caption: '🎵 ' + song.name + ' — ' + song.singer + '\n来源：' + r.source,
        })
        if (!audioRes || !audioRes.ok) {
          await tg('sendMessage', {
            chat_id: chatId,
            parse_mode: 'HTML',
            text: '🎵 <b>' + esc(song.name) + '</b> — ' + esc(song.singer) + '\n来源：' + esc(r.source) + '\n\n<a href="' + esc(r.url) + '">▶️ 点击播放 / 下载</a>',
          })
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
          text: '🎵 <b>音乐机器人已就绪</b>\n\n直接发送 <b>歌名</b> 或 <b>歌手+歌名</b> 搜索，点数字选歌。',
        })
        return new Response('ok')
      }
      if (text.startsWith('/search')) {
        text = text.replace(/^\/search(@\w+)?\s*/, '').trim()
        if (!text) {
          await tg('sendMessage', { chat_id: chatId, text: '用法：/search 歌名或歌手' })
          return new Response('ok')
        }
      } else if (text.startsWith('/')) {
        return new Response('ok')
      }

      const wait = await tg('sendMessage', { chat_id: chatId, text: '🔍 搜索中…' })
      const waitId = wait && wait.result && wait.result.message_id
      const songs = await search(text)
      if (!songs.length) {
        if (waitId) await tg('editMessageText', { chat_id: chatId, message_id: waitId, text: '没找到相关歌曲，换个关键词\n' + lastDebug })
        return new Response('ok')
      }
      const list = songs.map((s, i) => (i + 1) + '. ' + s.name + ' — ' + s.singer).join('\n')
      const row = songs.map((_, i) => ({ text: String(i + 1), callback_data: 'song:' + i }))
      const payload = {
        chat_id: chatId,
        text: '🎶 搜索「' + text + '」：\n\n' + list + '\n\n👇 点数字选歌',
        reply_markup: { inline_keyboard: [row] },
      }
      if (waitId) await tg('editMessageText', { ...payload, message_id: waitId })
      else await tg('sendMessage', payload)
      return new Response('ok')
    } catch (e) {
      return new Response('ok')
    }
  },
}
