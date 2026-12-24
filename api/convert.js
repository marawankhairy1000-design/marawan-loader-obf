// POST /api/convert  →  { loadstring, note }
// loadstring(game:HttpGet("https://marawan-loader-obf.vercel.app/api/loader?src=NAME:pr_ID"))()

const { obfuscate } = require('../lib/obfuscate'); // put obfuscate.js in /lib, NOT /api

const MY_DOMAIN = 'https://marawan-loader-obf.vercel.app';

async function uploadPasteRs(code) {
  try {
    const r = await fetch('https://paste.rs/', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: code,
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) {
      const url = (await r.text()).trim();
      const m = url.match(/^https?:\/\/paste\.rs\/([A-Za-z0-9]+)$/);
      if (m) return { id: m[1], service: 'pr' };
    }
  } catch (e) { console.error('[paste.rs]', e.message); }
  return null;
}

async function uploadDpaste(code) {
  try {
    const r = await fetch('https://dpaste.com/api/v2/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        content: code,
        syntax: 'lua',
        expiry_days: '365',
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) {
      let url = (await r.text()).trim();
      const m = url.match(/^https?:\/\/dpaste\.com\/([A-Za-z0-9]+)(\.txt)?$/);
      if (m) return { id: m[1], service: 'dp' };
    }
  } catch (e) { console.error('[dpaste.com]', e.message); }
  return null;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  const rawCode = body.code || '';
  const rawName = (body.name || '').trim();

  if (!rawCode.trim()) {
    return res.status(400).json({ error: 'Please enter Lua code first' });
  }

  // Obfuscate BEFORE it ever touches a paste service, so the only thing
  // that ever leaves your server (and the only thing that's ever hosted
  // publicly) is the obfuscated version.
  let code;
  try {
    code = obfuscate(rawCode);
  } catch (e) {
    console.error('[obfuscate]', e.message);
    return res.status(500).json({ error: 'Obfuscation failed: ' + e.message });
  }

  const safeName = rawName.replace(/[^A-Za-z0-9_-]/g, '');

  let uploaded = await uploadPasteRs(code);
  if (!uploaded) uploaded = await uploadDpaste(code);

  if (uploaded) {
    const id = `${uploaded.service}_${uploaded.id}`;
    const srcParam = safeName ? `${safeName}:${id}` : id;
    const rawUrl = `${MY_DOMAIN}/api/loader?src=${srcParam}`;
    const loadstring = `loadstring(game:HttpGet("${rawUrl}"))()`;

    return res.status(200).json({
      loadstring,
      method: 'url',
      name: safeName || '',
      note: '✅ Ready — obf by MARAWAN',
    });
  }

  // Fallback: Base64
  const b64 = Buffer.from(code, 'utf-8').toString('base64');
  const dataUrl = `data:text/plain;base64,${b64}`;
  const loadstring = `loadstring(game:HttpGet("${dataUrl}"))()`;
  return res.status(200).json({
    loadstring,
    method: 'base64',
    note: '⚠️ Base64 fallback — obf by MARAWAN',
  });
};
