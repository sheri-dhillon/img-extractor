const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const sharp = require('sharp');
const archiver = require('archiver');
const path = require('path');
const cors = require('cors');
const { URL } = require('url');
const crypto = require('crypto');

// Allowed extensions / mime types (shared)
const allowedExts = new Set(['png','jpg','jpeg','webp','svg','avif','gif']);
const allowedMimes = new Set(['image/png','image/jpeg','image/webp','image/svg+xml','image/avif','image/gif']);

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// In-memory puppeteer sessions for interactive solves
const puppeteerSessions = new Map();

// Lazy Puppeteer renderer for JS-heavy pages
async function renderPageWithPuppeteer(url, opts = {}) {
  // Allow disabling Puppeteer via env var (set to "false" or "0" to disable)
  const usePuppeteer = (process.env.USE_PUPPETEER || 'true').toLowerCase();
  if (usePuppeteer === 'false' || usePuppeteer === '0') {
    throw new Error('Puppeteer disabled by environment');
  }

  let browser;
  try {
    // prefer puppeteer-extra + stealth when available to reduce bot detection
    let puppeteerLauncher = null;
    try {
      const puppeteerExtra = require('puppeteer-extra');
      try {
        const StealthPlugin = require('puppeteer-extra-plugin-stealth');
        puppeteerExtra.use(StealthPlugin());
      } catch (e) {
        // plugin not available
      }
      puppeteerLauncher = puppeteerExtra;
    } catch (e) {
      // fallback to plain puppeteer
      puppeteerLauncher = require('puppeteer');
    }
    const launchOpts = Object.assign({ args: ['--no-sandbox', '--disable-setuid-sandbox'] }, opts);
    browser = await puppeteerLauncher.launch(launchOpts);
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
    await page.setViewport({ width: 1366, height: 768 });
    // give the page more time to load dynamic content
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });
    await page.waitForTimeout(800);
    const content = await page.content();
    await browser.close();
    return content;
  } catch (err) {
    try { if (browser && browser.close) await browser.close(); } catch (e) {}
    throw err;
  }
}

async function fetchHtmlMaybeRender(url) {
  try {
    const browserHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9'
    };
    const resp = await axios.get(url, { timeout: 15000, headers: browserHeaders });
    if (!resp || (resp.status && resp.status >= 400)) {
      throw new Error(`HTTP ${resp && resp.status}`);
    }
    let html = resp.data || '';
    // Quick heuristic: if there are no <img> tags OR a bot/challenge meta refresh, try a Puppeteer render
    try {
      const $ = cheerio.load(html);
      const hasImgs = ($('img').length > 0);
      const metaRefresh = $('meta[http-equiv="refresh"]').attr('content') || '';
      const hasMetaRefresh = String(metaRefresh).toLowerCase().includes('.well-known/sgcaptcha');
      if (!hasImgs || hasMetaRefresh) {
        // attempt puppeteer render; try headless first, then headful if necessary
        try {
          html = await renderPageWithPuppeteer(url);
        } catch (e) {
          try { html = await renderPageWithPuppeteer(url, { headless: false }); } catch (e2) { /* ignore */ }
        }
      }
    } catch (e) {
      // parsing error: try puppeteer as fallback
      try { html = await renderPageWithPuppeteer(url); } catch (e) {}
    }
    return html;
  } catch (err) {
    // On network errors or blocked responses, attempt render as fallback
    try {
      const html = await renderPageWithPuppeteer(url, { headless: false });
      return html;
    } catch (e) {
      throw err;
    }
  }
}

function resolveUrl(src, base) {
  try {
    return new URL(src, base).href;
  } catch (e) {
    return null;
  }
}

function normalizeKey(urlStr) {
  try {
    const u = new URL(urlStr);
    // remove query and fragment
    let name = path.basename(u.pathname || '') || u.href;
    // strip common size/variant tokens: @2x, -200x200, _200x200, -thumb, -small, -medium, -large
    name = name.replace(/@\dx/gi, '');
    name = name.replace(/[-_]\d+x\d+(?=\.[a-zA-Z0-9]+|$)/g, '');
    name = name.replace(/-(thumb|thumbnail|small|medium|large)/gi, '');
    // strip appended size suffixes like -200px
    name = name.replace(/-\d+px/gi, '');
    // lower-case for grouping
    return name.toLowerCase();
  } catch (e) {
    return String(urlStr).toLowerCase();
  }
}

function createSvgWrapper(buffer, contentType) {
  const mime = contentType || 'image/png';
  const b64 = buffer.toString('base64');
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">\n  <image x="0" y="0" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" href="data:${mime};base64,${b64}" />\n</svg>`;
  return Buffer.from(svg, 'utf8');
}

app.post('/extract', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'Missing url' });

  // Validate URL structure
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ error: 'Invalid URL: must start with http:// or https://' });
    }
  } catch (e) {
    return res.status(400).json({ error: 'Invalid URL format' });
  }

  try {
    let html;
    try {
      html = await fetchHtmlMaybeRender(url);
    } catch (fetchErr) {
      const status = fetchErr.response && fetchErr.response.status;
      return res.status(502).json({ error: `Failed to load website (HTTP ${status || fetchErr.code || 'error'})` });
    }

    if (!html) return res.status(502).json({ error: 'Failed to retrieve HTML from site' });
    const $ = cheerio.load(html);
    const images = new Set();

    $('img').each((i, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src') || '';
      const resolved = resolveUrl(src, url);
      if (resolved) images.add(resolved);
    });

    // background images in inline styles
    $('[style]').each((i, el) => {
      const style = $(el).attr('style');
      const matches = /background-image:\s*url\(([^)]+)\)/gi.exec(style);
      if (matches && matches[1]) {
        const raw = matches[1].replace(/['"]/g, '').trim();
        const resolved = resolveUrl(raw, url);
        if (resolved) images.add(resolved);
      }
    });

    // <source srcset> elements (picture, video posters etc)
    $('source').each((i, el) => {
      const src = $(el).attr('src') || $(el).attr('srcset');
      if (src) {
        const candidate = src.split(',')[0].split(' ')[0];
        const resolved = resolveUrl(candidate, url);
        if (resolved) images.add(resolved);
      }
    });

    // Verify each image sequentially to ensure we "touch" every URL found
    const imageList = Array.from(images);
    const results = [];
    for (let i = 0; i < imageList.length; i++) {
      const imgUrl = imageList[i];
      try {
        // quick check by extension: if extension present and not allowed, skip
        let ext = '';
        try { ext = path.extname(new URL(imgUrl).pathname || '').replace('.', '').toLowerCase(); } catch(e) { ext = ''; }
        if (ext && !allowedExts.has(ext)) {
          // skip fetching disallowed types
          continue;
        }
        const r = await fetchImageBuffer(imgUrl, url);
        // if content-type present and not allowed, skip
        const ct = (r.contentType || '').split(';')[0].toLowerCase();
        if (ct && !allowedMimes.has(ct)) {
          continue;
        }
        results.push({ url: imgUrl, ok: true, size: r.buffer ? r.buffer.length : 0, contentType: r.contentType || null, hash: r.hash || null });
      } catch (e) {
        // include useful error info
        const errMsg = (e && e.response && e.response.status) ? `HTTP ${e.response.status}` : (e.code || e.message || String(e));
        results.push({ url: imgUrl, ok: false, error: errMsg });
      }
    }

    res.json({ images: results });
  } catch (err) {
    // Map common network errors to friendly messages
    const code = err.code;
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      return res.status(502).json({ error: 'Website not found (DNS error)' });
    }
    if (code === 'ECONNREFUSED') {
      return res.status(502).json({ error: 'Connection refused by remote host' });
    }
    if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') {
      return res.status(504).json({ error: 'Request timed out while contacting the website' });
    }
    // If axios returned a response, surface its status
    if (err.response && err.response.status) {
      return res.status(502).json({ error: `Website responded with HTTP ${err.response.status}` });
    }
    // Generic failure
    return res.status(500).json({ error: 'Failed to fetch or parse URL', details: err.message });
  }
});

// Extract from provided HTML (non-SSE)
app.post('/extract-html', async (req, res) => {
  const { html, baseUrl } = req.body;
  if (!html) return res.status(400).json({ error: 'Missing html' });

  try {
    const $ = cheerio.load(html);
    const images = new Set();

    $('img').each((i, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src') || '';
      const resolved = resolveUrl(src, baseUrl || '');
      if (resolved) images.add(resolved);
    });
    $('[style]').each((i, el) => {
      const style = $(el).attr('style') || '';
      const matches = /background-image:\s*url\(([^)]+)\)/gi.exec(style);
      if (matches && matches[1]) {
        const raw = matches[1].replace(/['"]/g, '').trim();
        const resolved = resolveUrl(raw, baseUrl || '');
        if (resolved) images.add(resolved);
      }
    });
    $('source').each((i, el) => {
      const src = $(el).attr('src') || $(el).attr('srcset');
      if (src) {
        const candidate = src.split(',')[0].split(' ')[0];
        const resolved = resolveUrl(candidate, baseUrl || '');
        if (resolved) images.add(resolved);
      }
    });

    const imageList = Array.from(images);
    const results = [];
    for (let i = 0; i < imageList.length; i++) {
      const imgUrl = imageList[i];
      try {
        // extension pre-check
        let ext = '';
        try { ext = path.extname(new URL(imgUrl).pathname || '').replace('.', '').toLowerCase(); } catch(e) { ext = ''; }
        if (ext && !allowedExts.has(ext)) continue;
        const r = await fetchImageBuffer(imgUrl, baseUrl || '');
        const ct = (r.contentType || '').split(';')[0].toLowerCase();
        if (ct && !allowedMimes.has(ct)) continue;
        let width = null, height = null;
        try { const meta = await sharp(r.buffer).metadata(); width = meta.width || null; height = meta.height || null; } catch(e) {}
        results.push({ url: imgUrl, ok: true, size: r.buffer ? r.buffer.length : 0, contentType: r.contentType || null, hash: r.hash || null, width, height });
      } catch (e) {
        const errMsg = (e && e.response && e.response.status) ? `HTTP ${e.response.status}` : (e.code || e.message || String(e));
        results.push({ url: imgUrl, ok: false, error: errMsg });
      }
    }

    return res.json({ images: results });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to parse html', details: err.message });
  }
});

// Start an interactive Puppeteer session (headful) so the user can solve captchas/challenges.
// Returns a sessionId which can be used to extract from the live page.
app.post('/puppeteer/open', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'Missing url' });
  try {
    // launch using the same puppeteer launcher logic (puppeteer-extra when available)
    let puppeteerLauncher = null;
    try {
      const puppeteerExtra = require('puppeteer-extra');
      try { const StealthPlugin = require('puppeteer-extra-plugin-stealth'); puppeteerExtra.use(StealthPlugin()); } catch (e) {}
      puppeteerLauncher = puppeteerExtra;
    } catch (e) {
      puppeteerLauncher = require('puppeteer');
    }
    const browser = await puppeteerLauncher.launch({ headless: false, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
    await page.setViewport({ width: 1366, height: 768 });
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 }).catch(() => {});
    const sessionId = crypto.randomBytes(8).toString('hex');
    puppeteerSessions.set(sessionId, { browser, page, url, created: Date.now() });
    return res.json({ sessionId, message: 'Puppeteer session started. Solve the challenge in the opened browser window, then call /puppeteer/extract.' });
  } catch (err) {
    console.error('Failed to start puppeteer session', err.message || err);
    return res.status(500).json({ error: 'Failed to start puppeteer session', details: err.message });
  }
});

// Extract images from an existing Puppeteer session and then close it.
app.post('/puppeteer/extract', async (req, res) => {
  const { sessionId } = req.body;
  if (!sessionId) return res.status(400).json({ error: 'Missing sessionId' });
  const sess = puppeteerSessions.get(sessionId);
  if (!sess) return res.status(404).json({ error: 'Session not found' });
  try {
    const { page, browser, url } = sess;
    // grab the live content
    const html = await page.content();
    // reuse extract-html logic (parse and fetch images)
    const $ = cheerio.load(html);
    const images = new Set();
    $('img').each((i, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src') || '';
      const resolved = resolveUrl(src, url || '');
      if (resolved) images.add(resolved);
    });
    $('[style]').each((i, el) => {
      const style = $(el).attr('style') || '';
      const matches = /background-image:\s*url\(([^)]+)\)/gi.exec(style);
      if (matches && matches[1]) {
        const raw = matches[1].replace(/['\"]/g, '').trim();
        const resolved = resolveUrl(raw, url || '');
        if (resolved) images.add(resolved);
      }
    });
    $('source').each((i, el) => {
      const src = $(el).attr('src') || $(el).attr('srcset');
      if (src) {
        const candidate = src.split(',')[0].split(' ')[0];
        const resolved = resolveUrl(candidate, url || '');
        if (resolved) images.add(resolved);
      }
    });

    const imageList = Array.from(images);
    const results = [];
    for (let i = 0; i < imageList.length; i++) {
      const imgUrl = imageList[i];
      try {
        let ext = '';
        try { ext = path.extname(new URL(imgUrl).pathname || '').replace('.', '').toLowerCase(); } catch(e) { ext = ''; }
        if (ext && !allowedExts.has(ext)) continue;
        const r = await fetchImageBuffer(imgUrl, url || '');
        const ct = (r.contentType || '').split(';')[0].toLowerCase();
        if (ct && !allowedMimes.has(ct)) continue;
        let width = null, height = null;
        try { const meta = await sharp(r.buffer).metadata(); width = meta.width || null; height = meta.height || null; } catch(e) {}
        results.push({ url: imgUrl, ok: true, size: r.buffer ? r.buffer.length : 0, contentType: r.contentType || null, hash: r.hash || null, width, height });
      } catch (e) {
        const errMsg = (e && e.response && e.response.status) ? `HTTP ${e.response.status}` : (e.code || e.message || String(e));
        results.push({ url: imgUrl, ok: false, error: errMsg });
      }
    }

    // close session
    try { await browser.close(); } catch (e) {}
    puppeteerSessions.delete(sessionId);
    return res.json({ images: results });
  } catch (err) {
    console.error('Extraction from session failed', err.message || err);
    try { if (sess.browser) await sess.browser.close(); } catch (e) {}
    puppeteerSessions.delete(sessionId);
    return res.status(500).json({ error: 'Failed to extract from session', details: err.message });
  }
});

// Server-Sent Events endpoint for streaming per-image extraction progress
app.get('/extract-sse', async (req, res) => {
  const url = req.query.url;
  if (!url) return res.status(400).send('Missing url');

  // Validate URL structure
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ error: 'Invalid URL: must start with http:// or https://' });
    }
  } catch (e) {
    return res.status(400).json({ error: 'Invalid URL format' });
  }

  // Set SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders && res.flushHeaders();

  try {
    let html;
    try {
      html = await fetchHtmlMaybeRender(url);
    } catch (fetchErr) {
      const status = fetchErr.response && fetchErr.response.status;
      res.write(`event: error\n`);
      res.write(`data: ${JSON.stringify({ error: `Failed to load website (HTTP ${status || fetchErr.code || 'error'})` })}\n\n`);
      return res.end();
    }

    if (!html) {
      res.write(`event: error\n`);
      res.write(`data: ${JSON.stringify({ error: 'Failed to retrieve HTML from site' })}\n\n`);
      return res.end();
    }
    const $ = cheerio.load(html);
    const images = new Set();

    $('img').each((i, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src') || '';
      const resolved = resolveUrl(src, url);
      if (resolved) images.add(resolved);
    });
    $('[style]').each((i, el) => {
      const style = $(el).attr('style');
      const matches = /background-image:\s*url\(([^)]+)\)/gi.exec(style);
      if (matches && matches[1]) {
        const raw = matches[1].replace(/['"]/g, '').trim();
        const resolved = resolveUrl(raw, url);
        if (resolved) images.add(resolved);
      }
    });
    $('source').each((i, el) => {
      const src = $(el).attr('src') || $(el).attr('srcset');
      if (src) {
        const candidate = src.split(',')[0].split(' ')[0];
        const resolved = resolveUrl(candidate, url);
        if (resolved) images.add(resolved);
      }
    });

    const imageList = Array.from(images);

    // First: fetch each image and collect metadata (size, hash, resolution)
    const fetched = [];
    for (let i = 0; i < imageList.length; i++) {
      const imgUrl = imageList[i];
      try {
        // quick extension check: skip if extension present and not allowed
        let ext = '';
        try { ext = path.extname(new URL(imgUrl).pathname || '').replace('.', '').toLowerCase(); } catch(e) { ext = ''; }
        if (ext && !allowedExts.has(ext)) {
          // skip this URL
          continue;
        }
        const r = await fetchImageBuffer(imgUrl, url);
        const ct = (r.contentType || '').split(';')[0].toLowerCase();
        if (ct && !allowedMimes.has(ct)) {
          // skip disallowed mime types
          continue;
        }
        let width = null, height = null;
        try {
          const meta = await sharp(r.buffer).metadata();
          width = meta.width || null;
          height = meta.height || null;
        } catch (metaErr) {
          // ignore metadata errors
        }
        fetched.push({ index: i, url: imgUrl, ok: true, size: r.buffer ? r.buffer.length : 0, contentType: r.contentType || null, hash: r.hash || null, width, height, buffer: r.buffer });
      } catch (e) {
        const errMsg = (e && e.response && e.response.status) ? `HTTP ${e.response.status}` : (e.code || e.message || String(e));
        fetched.push({ index: i, url: imgUrl, ok: false, error: errMsg });
      }
    }

    // Group by filename (basename) to choose the highest-quality variant per file
    const groups = new Map();
    for (const item of fetched) {
      const key = normalizeKey(item.url);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }

    // Deduplicate exact identical content across groups by hash
    const seenHashes = new Set();
    const chosen = [];
    for (const [key, items] of groups.entries()) {
      // pick the best candidate in this group: prefer largest resolution (width*height), then largest byte size
      const okItems = items.filter(it => it.ok);
      if (okItems.length === 0) continue;
      okItems.sort((a,b) => {
        const aRes = (a.width && a.height) ? (a.width * a.height) : 0;
        const bRes = (b.width && b.height) ? (b.width * b.height) : 0;
        if (bRes !== aRes) return bRes - aRes;
        return (b.size || 0) - (a.size || 0);
      });
      // pick first that isn't already seen by hash
      let picked = null;
      for (const cand of okItems) {
        if (cand.hash && seenHashes.has(cand.hash)) {
          continue;
        }
        picked = cand;
        break;
      }
      // if all candidates had seen hashes, fallback to first candidate
      if (!picked) picked = okItems[0];
      if (picked && picked.hash) seenHashes.add(picked.hash);
      chosen.push(picked);
    }

    // Also include any failed items (optional) — keep them after chosen successes
    const failed = fetched.filter(it => !it.ok);

    // Emit chosen items in order of their original index
    chosen.sort((a,b) => a.index - b.index);
    for (const item of chosen) {
      const evt = { index: item.index, url: item.url, ok: true, size: item.size, contentType: item.contentType, hash: item.hash, width: item.width, height: item.height };
      res.write(`event: image\n`);
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    }

    // Emit failures
    for (const f of failed) {
      const evt = { index: f.index, url: f.url, ok: false, error: f.error };
      res.write(`event: image\n`);
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    }

    // done (report unique emitted count)
    res.write(`event: done\n`);
    res.write(`data: ${JSON.stringify({ count: chosen.length })}\n\n`);
    return res.end();
  } catch (err) {
    const code = err.code;
    let message = 'Failed to fetch or parse URL';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') message = 'Website not found (DNS error)';
    else if (code === 'ECONNREFUSED') message = 'Connection refused by remote host';
    else if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') message = 'Request timed out while contacting the website';
    else if (err.response && err.response.status) message = `Website responded with HTTP ${err.response.status}`;

    res.write(`event: error\n`);
    res.write(`data: ${JSON.stringify({ error: message })}\n\n`);
    return res.end();
  }
});

async function fetchImageBuffer(imageUrl, referer) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Accept: 'image/*,*/*;q=0.8'
  };
  if (referer) headers.Referer = referer;

  const opts = {
    responseType: 'arraybuffer',
    timeout: 30000,
    headers,
    maxRedirects: 5
  };

  // Simple retry logic for transient network errors
  const maxAttempts = 2;
  let attempt = 0;
  while (attempt < maxAttempts) {
    try {
      const resp = await axios.get(imageUrl, opts);
      const buf = Buffer.from(resp.data);
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      return { buffer: buf, contentType: resp.headers['content-type'], status: resp.status, hash };
    } catch (err) {
      attempt++;
      const code = err.code || (err.response && err.response.status);
      // retry on common transient codes
      if (attempt >= maxAttempts) {
        throw err;
      }
      if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNABORTED'].includes(err.code)) {
        // small delay then retry
        await new Promise(r => setTimeout(r, 500 * attempt));
        continue;
      }
      // for HTTP 429 or 5xx, retry once
      const status = err.response && err.response.status;
      if (status && (status === 429 || (status >= 500 && status < 600))) {
        await new Promise(r => setTimeout(r, 500 * attempt));
        continue;
      }
      // otherwise don't retry
      throw err;
    }
  }
}

function extForFormat(format) {
  const f = (format || '').toLowerCase();
  if (f === 'jpg') return 'jpg';
  if (f === 'jpeg') return 'jpeg';
  if (f === 'png') return 'png';
  if (f === 'webp') return 'webp';
  if (f === 'svg') return 'svg';
  return 'bin';
}

app.get('/download', async (req, res) => {
  const imageUrl = req.query.url;
  let format = req.query.format || '';
  const referer = req.query.referer;
  if (!imageUrl) return res.status(400).send('Missing url');
  format = format.toLowerCase();
  try {
    const { buffer, contentType } = await fetchImageBuffer(imageUrl, referer);
    const originalIsSvg = (contentType || '').includes('svg');

    // If requested format is SVG and original isn't SVG, wrap raster inside an SVG
    if (format === 'svg' && !originalIsSvg) {
      const svgBuf = createSvgWrapper(buffer, contentType);
      res.setHeader('Content-Type', 'image/svg+xml');
      const filename = path.basename(new URL(imageUrl).pathname) || 'image';
      const outName = filename.includes('.') ? filename.replace(/\.[^/.]+$/, `.svg`) : `${filename}.svg`;
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      return res.send(svgBuf);
    }

    // If no format requested, send original
    if (!format) {
      res.setHeader('Content-Type', contentType || 'application/octet-stream');
      const filename = path.basename(new URL(imageUrl).pathname) || 'image';
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(buffer);
    }

    // Attempt conversion to requested format, fallback to original on failure
    const targetExt = extForFormat(format);

    try {
      if (targetExt === 'svg') {
        if (originalIsSvg) {
          res.setHeader('Content-Type', 'image/svg+xml');
          const filename = path.basename(new URL(imageUrl).pathname) || 'image.svg';
          const outName = filename.includes('.') ? filename.replace(/\.[^/.]+$/, `.svg`) : `${filename}.svg`;
          res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
          return res.send(buffer);
        } else {
          const svgBuf = createSvgWrapper(buffer, contentType);
          res.setHeader('Content-Type', 'image/svg+xml');
          const filename = path.basename(new URL(imageUrl).pathname) || 'image';
          const outName = filename.includes('.') ? filename.replace(/\.[^/.]+$/, `.svg`) : `${filename}.svg`;
          res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
          return res.send(svgBuf);
        }
      }

      const image = sharp(buffer);
      let converted;
      if (targetExt === 'png') converted = await image.png().toBuffer();
      else if (targetExt === 'webp') converted = await image.webp().toBuffer();
      else if (targetExt === 'jpeg' || targetExt === 'jpg') converted = await image.jpeg({ quality: 90 }).toBuffer();
      else converted = buffer;

      res.setHeader('Content-Type', `image/${targetExt === 'jpg' ? 'jpeg' : targetExt}`);
      const filename = path.basename(new URL(imageUrl).pathname) || `image.${targetExt}`;
      const outName = filename.includes('.') ? filename.replace(/\.[^/.]+$/, `.${targetExt}`) : `${filename}.${targetExt}`;
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      return res.send(converted);
    } catch (convErr) {
      console.error('Conversion failed, sending original:', convErr.message || convErr);
      // fallback: send original
      res.setHeader('Content-Type', contentType || 'application/octet-stream');
      const filename = path.basename(new URL(imageUrl).pathname) || 'image';
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(buffer);
    }
  } catch (err) {
    res.status(500).send('Failed to download or convert image: ' + err.message);
  }
});

app.post('/download-zip', async (req, res) => {
  const { images, format } = req.body;
  const referer = req.body.referer;
  if (!images || !Array.isArray(images) || images.length === 0) return res.status(400).json({ error: 'No images provided' });
  const outName = `images_${Date.now()}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);

  const archive = archiver('zip');
  archive.on('error', (err) => { console.error('Archive error', err); try { res.status(500).end(); } catch(e){} });
  archive.pipe(res);

  for (let i = 0; i < images.length; i++) {
    const imageUrl = images[i];
    try {
      const { buffer, contentType } = await fetchImageBuffer(imageUrl, referer);
      const originalExt = (contentType && contentType.includes('svg')) ? 'svg' : path.extname(new URL(imageUrl).pathname).replace('.', '') || 'bin';
      const targetExt = format ? extForFormat(format) : originalExt;

      let fileBuffer = buffer;
      let finalExt = targetExt;

      if (targetExt === 'svg') {
        if (contentType && contentType.includes('svg')) {
          // already svg, keep as-is
          fileBuffer = buffer;
          finalExt = 'svg';
        } else {
          // wrap raster inside an SVG
          try {
            fileBuffer = createSvgWrapper(buffer, contentType);
            finalExt = 'svg';
          } catch (wrapErr) {
            console.error('SVG wrap failed for', imageUrl, wrapErr.message || wrapErr);
            // fallback to original buffer and extension
            fileBuffer = buffer;
            finalExt = originalExt;
          }
        }
      } else if (format && targetExt !== 'svg') {
        try {
          const image = sharp(buffer);
          if (targetExt === 'png') fileBuffer = await image.png().toBuffer();
          else if (targetExt === 'webp') fileBuffer = await image.webp().toBuffer();
          else if (targetExt === 'jpeg' || targetExt === 'jpg') fileBuffer = await image.jpeg({ quality: 90 }).toBuffer();
        } catch (convErr) {
          console.error('Image convert failed for', imageUrl, convErr.message || convErr);
          // fallback to original buffer and extension
          fileBuffer = buffer;
          finalExt = originalExt;
        }
      }

      const baseName = path.basename(new URL(imageUrl).pathname) || `image_${i + 1}`;
      const safeName = baseName.includes('.') ? baseName.replace(/\.[^/.]+$/, `.${finalExt}`) : `${baseName}.${finalExt}`;
      archive.append(fileBuffer, { name: safeName });
    } catch (e) {
      // skip failures per-image
      continue;
    }
  }

  archive.finalize();
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on http://localhost:${PORT}`));
