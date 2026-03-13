export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // API routes
    if (path.startsWith('/api/')) {
      return handleAPI(request, env, url);
    }

    // All other routes -> assets (index.html, manifest, icons, sw.js)
    // Share target uses action="/" so index.html handles query params client-side
    return env.ASSETS.fetch(request);
  }
};

async function handleAPI(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  if (method === 'OPTIONS') {
    return new Response(null, { headers: cors });
  }

  // GET /api/oembed?url=...
  if (path === '/api/oembed' && method === 'GET') {
    const videoUrl = url.searchParams.get('url');
    if (!videoUrl) return json({ error: 'Missing url' }, 400, cors);

    // Check cache
    const videoId = extractVideoId(videoUrl);
    if (videoId) {
      const cached = await env.KV.get(`oembed:${videoId}`, 'json');
      if (cached) return json(cached, 200, cors);
    }

    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`;
    const res = await fetch(oembedUrl);
    if (!res.ok) return json({ error: 'oEmbed failed' }, 502, cors);
    const data = await res.json();

    // Cache for 7 days
    if (videoId) {
      await env.KV.put(`oembed:${videoId}`, JSON.stringify(data), { expirationTtl: 604800 });
    }
    return json(data, 200, cors);
  }

  // GET /api/marks
  if (path === '/api/marks' && method === 'GET') {
    const list = await env.KV.list({ prefix: 'mark:' });
    const marks = [];
    for (const key of list.keys) {
      const val = await env.KV.get(key.name, 'json');
      if (val) marks.push(val);
    }
    marks.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return json(marks, 200, cors);
  }

  // POST /api/marks
  if (path === '/api/marks' && method === 'POST') {
    const body = await request.json();
    const { videoId, title, thumbnail, seconds, note } = body;
    if (!videoId || seconds == null) return json({ error: 'Missing videoId or seconds' }, 400, cors);

    const id = `${Date.now()}_${videoId}_${seconds}`;
    const mark = {
      id,
      videoId,
      title: title || videoId,
      thumbnail: thumbnail || '',
      seconds: parseInt(seconds),
      note: note || '',
      createdAt: Date.now(),
    };
    await env.KV.put(`mark:${id}`, JSON.stringify(mark));
    return json(mark, 201, cors);
  }

  // POST /api/transcribe
  if (path === '/api/transcribe' && method === 'POST') {
    const audioData = await request.arrayBuffer();
    if (!audioData.byteLength) return json({ error: 'No audio data' }, 400, cors);
    const result = await env.AI.run('@cf/openai/whisper', {
      audio: [...new Uint8Array(audioData)],
    });
    return json({ text: result.text || '' }, 200, cors);
  }

  // DELETE /api/marks/:id
  const deleteMatch = path.match(/^\/api\/marks\/(.+)$/);
  if (deleteMatch && method === 'DELETE') {
    const id = decodeURIComponent(deleteMatch[1]);
    await env.KV.delete(`mark:${id}`);
    return json({ ok: true }, 200, cors);
  }

  return json({ error: 'Not found' }, 404, cors);
}

function extractVideoId(input) {
  if (!input) return null;
  const patterns = [
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const p of patterns) {
    const m = input.match(p);
    if (m) return m[1];
  }
  return null;
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}
