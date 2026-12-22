// GET /api/loader?src=NAME:pr_XXXX  أو  ?src=pr_XXXX
// يرجع كود Lua خام مع توقيع "obf by MARAWAN" في الأعلى

const SIGNATURE = '-- obf by MARAWAN\n\n';

const SERVICES = {
  pr: { base: 'https://paste.rs/',   suffix: ''     },
  dp: { base: 'https://dpaste.com/', suffix: '.txt' },
};

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Access-Control-Allow-Origin', '*');

  const src = String(req.query.src || '').trim();
  if (!src) {
    return res.status(400).send(SIGNATURE + '-- error: missing src parameter');
  }

  // لو في ':' → الجزء قبلها اسم (نتجاهله)، الباقي هو المعرّف
  let idPart = src;
  const colonIdx = src.indexOf(':');
  if (colonIdx !== -1) {
    idPart = src.substring(colonIdx + 1);
  }

  const m = idPart.match(/^(pr|dp)_([A-Za-z0-9]+)$/);
  if (!m) {
    return res.status(400).send(SIGNATURE + '-- error: invalid src format');
  }

  const [, serviceKey, remoteId] = m;
  const svc = SERVICES[serviceKey];
  const url = `${svc.base}${remoteId}${svc.suffix}`;

  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const code = await r.text();
    return res.status(200).send(SIGNATURE + code);
  } catch (e) {
    return res.status(500).send(SIGNATURE + `-- error: ${e.message}`);
  }
};
