'use strict';
// ============================================================================
//  lib/obfuscate.js — Heavy Lua Obfuscator
//  No `local` in output · no numeric literals · no math.*
//  Anti-dump bound to decryption · heavy anti-tamper · long lowercase names
// ============================================================================

const ALPHA   = 'abcdefghijklmnopqrstuvwxyz';
const KWLIST  = new Set([
  'and','break','do','else','elseif','end','false','for','function','goto',
  'if','in','local','nil','not','or','repeat','return','then','true',
  'until','while','self',
]);
const RESERVE = new Set([
  'game','workspace','script','shared','Instance','Vector2','Vector3','CFrame',
  'UDim','UDim2','Color3','BrickColor','Ray','Region3','TweenInfo','Random',
  'DateTime','Enum','_G','_VERSION','_ENV','string','table','math','os','io',
  'coroutine','utf8','bit32','debug','task','print','warn','error','assert',
  'pcall','xpcall','ipairs','pairs','next','select','type','typeof','tostring',
  'tonumber','unpack','rawget','rawset','rawequal','rawlen','setmetatable',
  'getmetatable','loadstring','load','require','collectgarbage','newproxy',
  'wait','spawn','delay','tick','elapsedTime','settings','UserSettings',
  'getfenv','setfenv','plugin',
]);

// ---------------------------------------------------------------------------
//  Long lowercase-only random identifier generator
// ---------------------------------------------------------------------------
function makeName(used) {
  while (true) {
    const len = 12 + Math.floor(Math.random() * 12);   // 12..23 chars
    let s = '';
    for (let i = 0; i < len; i++) s += ALPHA[Math.floor(Math.random() * 26)];
    if (KWLIST.has(s) || RESERVE.has(s) || used.has(s)) continue;
    used.add(s);
    return s;
  }
}

// ---------------------------------------------------------------------------
//  Tokenizer — fixed number handling (`1..2`, `0x1e+5`, hex, exponents)
// ---------------------------------------------------------------------------
function tokenize(src) {
  const T = [];
  let i = 0;
  const n = src.length;

  const longBr = p => {
    let j = p + 1, lv = 0;
    while (src[j] === '=') { lv++; j++; }
    return src[j] === '[' ? { lv, end: j + 1 } : null;
  };
  const readLong = (p, lv) => {
    const cl = ']' + '='.repeat(lv) + ']';
    const x  = src.indexOf(cl, p);
    if (x === -1) return { text: src.slice(p), end: n };
    return { text: src.slice(p, x + cl.length), end: x + cl.length };
  };

  while (i < n) {
    const ch = src[i];

    if (/\s/.test(ch)) {
      let j = i;
      while (j < n && /\s/.test(src[j])) j++;
      T.push({ type: 'ws', value: src.slice(i, j) });
      i = j;
      continue;
    }

    if (ch === '-' && src[i + 1] === '-') {
      const lb = src[i + 2] === '[' ? longBr(i + 2) : null;
      if (lb) {
        const { end } = readLong(lb.end, lb.lv);
        T.push({ type: 'comment', value: src.slice(i, end) });
        i = end;
      } else {
        let j = i;
        while (j < n && src[j] !== '\n') j++;
        T.push({ type: 'comment', value: src.slice(i, j) });
        i = j;
      }
      continue;
    }

    if (ch === '[') {
      const lb = longBr(i);
      if (lb) {
        const { text, end } = readLong(lb.end, lb.lv);
        T.push({ type: 'longstring', value: src.slice(i, end) });
        i = end;
        continue;
      }
    }

    if (ch === '"' || ch === "'") {
      const q = ch;
      let j = i + 1, buf = q;
      while (j < n && src[j] !== q) {
        if (src[j] === '\\') { buf += src[j] + (src[j + 1] || ''); j += 2; continue; }
        buf += src[j];
        j++;
      }
      buf += q; j++;
      T.push({ type: 'string', value: buf });
      i = j;
      continue;
    }

    // --- Number tokenizer (fixed) ---
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i, hex = false, dot = false, ex = false;
      if (src[j] === '0' && /[xX]/.test(src[j + 1] || '')) { hex = true; j += 2; }
      while (j < n) {
        const c = src[j];
        if (/[0-9]/.test(c)) { j++; continue; }
        if (hex && /[a-fA-F]/.test(c)) { j++; continue; }
        if (!hex && c === '.' && !dot && !ex) {
          if (src[j + 1] === '.') break;           // don't swallow `..`
          dot = true; j++; continue;
        }
        if (!hex && /[eE]/.test(c) && !ex) {
          ex = true; j++;
          if (/[+-]/.test(src[j] || '')) j++;
          continue;
        }
        break;
      }
      T.push({ type: 'number', value: src.slice(i, j) });
      i = j;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      const w = src.slice(i, j);
      T.push({ type: KWLIST.has(w) ? 'keyword' : 'name', value: w });
      i = j;
      continue;
    }

    const three = src.slice(i, i + 3);
    const two   = src.slice(i, i + 2);
    if (three === '...') { T.push({ type: 'sym', value: three }); i += 3; continue; }
    if (['..','==','~=','<=','>=','::'].includes(two)) {
      T.push({ type: 'sym', value: two }); i += 2; continue;
    }
    T.push({ type: 'sym', value: ch });
    i++;
  }
  return T;
}

// ---------------------------------------------------------------------------
//  Per-file shuffled alphabet
// ---------------------------------------------------------------------------
function makeAlphabet() {
  const a = ALPHA.split('');
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.join('');
}

// ---------------------------------------------------------------------------
//  UTF-8 byte conversion (code-point aware — emoji-safe)
// ---------------------------------------------------------------------------
function toBytes(s) {
  const out = [];
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
    else if (c < 0x10000) out.push(
      0xE0 | (c >> 12),
      0x80 | ((c >> 6) & 0x3F),
      0x80 | (c & 0x3F)
    );
    else out.push(
      0xF0 | (c >> 18),
      0x80 | ((c >> 12) & 0x3F),
      0x80 | ((c >> 6) & 0x3F),
      0x80 | (c & 0x3F)
    );
  }
  return out;
}

function encodeBytes(bytes, alpha) {
  let out = '';
  for (const b of bytes) out += alpha[Math.floor(b / 26)] + alpha[b % 26];
  return out;
}

// ---------------------------------------------------------------------------
//  Length encoding — 4 base-26 letters (0..456,975)
// ---------------------------------------------------------------------------
function encodeLen4(n) {
  if (n >= 456976) throw new Error('payload too large: ' + n);
  let out = '';
  for (let i = 3; i >= 0; i--) {
    out += ALPHA[Math.floor(n / Math.pow(26, i)) % 26];
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Anti-dump binding:  KEY = sum of byte values of "Lua" = 290
//  At runtime we recompute KEY from debug.getinfo(1,"S").what.
//  Any context where `what` ≠ "Lua" (or debug disabled) → wrong KEY →
//  stream unshifts to garbage → loadstring fails silently.
// ---------------------------------------------------------------------------
const KEY = 'Lua'.split('').reduce((s, c) => s + c.charCodeAt(0), 0);

function shiftStream(stream, key) {
  let out = '';
  for (let i = 0; i < stream.length; i++) {
    const c = stream[i];
    const o = ALPHA.indexOf(c);
    if (o === -1) { out += c; continue; }          // preserve symbols/punct
    const pos = i + 1;
    const s   = (key + pos) % 26;
    out += ALPHA[(o + s) % 26];
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Main obfuscator
// ---------------------------------------------------------------------------
function obfuscate(src) {
  const tokens = tokenize(src);
  const kept   = tokens.filter(t => t.type !== 'comment');
  const used   = new Set();
  const rename = new Map();

  const prevMeaningful = i => {
    for (let k = i - 1; k >= 0; k--) if (kept[k].type !== 'ws') return kept[k];
    return null;
  };

  // Rename every non-reserved identifier (except after `.` or `:`)
  for (let i = 0; i < kept.length; i++) {
    const t = kept[i];
    if (t.type !== 'name' || RESERVE.has(t.value)) continue;
    const p = prevMeaningful(i);
    if (p && p.type === 'sym' && (p.value === '.' || p.value === ':')) continue;
    if (!rename.has(t.value)) rename.set(t.value, makeName(used));
  }

  const alpha = makeAlphabet();

  // Random op-codes for this file
  const ops = [];
  while (ops.length < 3) {
    const l = ALPHA[Math.floor(Math.random() * 26)];
    if (!ops.includes(l)) ops.push(l);
  }
  const [opRaw, opStr, opNum] = ops;

  // Build instruction stream:  <op><len4><payload>
  let stream = '';
  for (let i = 0; i < kept.length; i++) {
    const t = kept[i];

    if (t.type === 'ws' || t.type === 'keyword' || t.type === 'sym') {
      stream += opRaw + encodeLen4(t.value.length) + t.value;
      continue;
    }

    if (t.type === 'name') {
      const p = prevMeaningful(i);
      const name = (p && p.type === 'sym' && (p.value === '.' || p.value === ':'))
        ? t.value
        : (rename.get(t.value) || t.value);
      stream += opRaw + encodeLen4(name.length) + name;
      continue;
    }

    if (t.type === 'string' || t.type === 'longstring') {
      const enc = encodeBytes(toBytes(t.value), alpha);
      stream += opStr + encodeLen4(enc.length) + enc;
      continue;
    }

    if (t.type === 'number') {
      const enc = encodeBytes(toBytes(t.value), alpha);
      stream += opNum + encodeLen4(enc.length) + enc;
      continue;
    }
  }

  // Shift whole stream by KEY-derived offsets
  const shifted = shiftStream(stream, KEY);

  return emitLua(shifted, alpha, opRaw, opStr, opNum, used);
}

// ---------------------------------------------------------------------------
//  Lua VM emitter
//  — NO `local`
//  — NO numeric literals
//  — NO math.*
//  — Anti-dump key derived at runtime from debug.getinfo(1,"S").what
// ---------------------------------------------------------------------------
function emitLua(shifted, alpha, opRaw, opStr, opNum, used) {
  const P = [];
  for (let i = 0; i < 42; i++) P.push(makeName(used));

  const [
    sbyte, schar, ssub, sfind, tconcat, tinsert, tonum, tostr, typ, pcall_,
    alphaP, opRawP, opStrP, opNumP, streamP, keyP,
    gInfoOk, gInfo, gWhat, gLoop,
    decoded, decPos, decChar, decByte, decShift, decOrigPos, decOrigChar,
    parsePos, outSrc, curOp, curLen, lenLoop, lenChar, lenDigit, payload,
    decBuf, decLoop, decA, decB,
    loader, chunk,
  ] = P;

  const params = P.join(',');

  return `(function(${params})
${sbyte}=string.byte
${schar}=string.char
${ssub}=string.sub
${sfind}=string.find
${tconcat}=table.concat
${tinsert}=table.insert
${tonum}=tonumber
${tostr}=tostring
${typ}=type
${pcall_}=pcall
if ${typ}(string)~="table" or ${typ}(${sbyte})~="function" or ${typ}(${schar})~="function" or ${typ}(${ssub})~="function" or ${typ}(${sfind})~="function" or ${typ}(table)~="table" or ${typ}(${tconcat})~="function" or ${typ}(${tinsert})~="function" or ${typ}(${tonum})~="function" or ${typ}(${tostr})~="function" or ${typ}(${typ})~="function" or ${typ}(${pcall_})~="function" then return end
if ${sbyte}("a")==#"" or ${sbyte}("a")==#"a" or ${sbyte}("z")==#"" then return end
if ${ssub}("abc",#"a",#"a")~="a" or ${ssub}("abc",#"aa",#"aa")~="b" or ${ssub}("abc",#"aaa",#"aaa")~="c" then return end
if ${schar}(${sbyte}("a"))~="a" then return end
${alphaP}="${alpha}"
${opRawP}="${opRaw}"
${opStrP}="${opStr}"
${opNumP}="${opNum}"
${streamP}="${shifted}"
${keyP}=#""
if debug and ${typ}(debug)=="table" and ${typ}(debug.getinfo)=="function" then
${gInfoOk},${gInfo}=${pcall_}(debug.getinfo,#"a","S")
if ${gInfoOk} and ${typ}(${gInfo})=="table" then
${gWhat}=${gInfo}.what or #""
for ${gLoop}=#"a",#${gWhat} do
${keyP}=${keyP}+${sbyte}(${gWhat},${gLoop})
end
end
end
${decoded}=#""
for ${decPos}=#"a",#${streamP} do
${decChar}=${ssub}(${streamP},${decPos},${decPos})
${decByte}=${sbyte}(${decChar})-${sbyte}("a")
if ${decByte}>=#"" and ${decByte}<=#"aaaaaaaaaaaaaaaaaaaaaaaaa" then
${decShift}=(${keyP}+${decPos})%#${alphaP}
${decOrigPos}=(${decByte}-${decShift})%#${alphaP}
${decOrigChar}=${schar}(${decOrigPos}+${sbyte}("a"))
else
${decOrigChar}=${decChar}
end
${decoded}=${decoded}..${decOrigChar}
end
${parsePos}=#"a"
${outSrc}=#""
while ${parsePos}<=#${decoded} do
${curOp}=${ssub}(${decoded},${parsePos},${parsePos})
${parsePos}=${parsePos}+#"a"
${curLen}=#""
for ${lenLoop}=#"a",#"aaaa" do
${lenChar}=${ssub}(${decoded},${parsePos},${parsePos})
${lenDigit}=${sbyte}(${lenChar})-${sbyte}("a")
${curLen}=${curLen}*#${alphaP}+${lenDigit}
${parsePos}=${parsePos}+#"a"
end
${payload}=${ssub}(${decoded},${parsePos},${parsePos}+${curLen}-#"a")
${parsePos}=${parsePos}+${curLen}
if ${curOp}==${opRawP} then
${outSrc}=${outSrc}..${payload}
elseif ${curOp}==${opStrP} or ${curOp}==${opNumP} then
${decBuf}=#""
for ${decLoop}=#"a",#${payload},#"aa" do
${decA}=${sfind}(${alphaP},${ssub}(${payload},${decLoop},${decLoop}),#"a",true)-#"a"
${decB}=${sfind}(${alphaP},${ssub}(${payload},${decLoop}+#"a",${decLoop}+#"a"),#"a",true)-#"a"
${decBuf}=${decBuf}..${schar}(${decA}*#${alphaP}+${decB})
end
if ${curOp}==${opNumP} then
${outSrc}=${outSrc}..${tostr}(${tonum}(${decBuf}) or ${decBuf})
else
${outSrc}=${outSrc}..${decBuf}
end
end
end
${loader}=loadstring or load
if ${loader} then
${chunk}=${loader}(${outSrc})
if ${chunk} then ${pcall_}(${chunk}) end
end
end)()`;
}

// ---------------------------------------------------------------------------
module.exports = { obfuscate };

if (require.main === module) {
  const fs = require('fs');
  const f  = process.argv[2];
  if (!f) { console.error('usage: node obfuscate.js <file.lua>'); process.exit(1); }
  process.stdout.write(obfuscate(fs.readFileSync(f, 'utf8')));
}
