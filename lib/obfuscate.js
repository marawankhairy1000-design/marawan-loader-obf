'use strict';

/**
 * A practical, dependency-free Lua obfuscator.
 * Layers:
 *   1. Strip comments
 *   2. Rename every local/global identifier that is NOT a reserved Roblox/Lua
 *      name to a random letters-only name (consistent throughout the file)
 *   3. Encrypt every quoted string literal (XOR, random per-file key) and
 *      replace it with a call to an injected decoder function
 *   4. Minify whitespace
 *
 * This is NOT a bytecode VM like Luraph — it is honest, readable-source
 * obfuscation. Nothing here is literally un-reversible: a patient person
 * with Lua knowledge can still deobfuscate it by hand. What it *does* do is
 * remove every human-friendly name and every readable string, which stops
 * casual "open it and read it" copying.
 */

const KEYWORDS = new Set([
  'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function',
  'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return',
  'then', 'true', 'until', 'while', 'self',
]);

// Names we must never rename: Roblox/Luau globals, standard library tables,
// and common members. Renaming these would break the script.
const RESERVED = new Set([
  'game', 'workspace', 'script', 'shared', '_G', '_VERSION',
  'Instance', 'Vector2', 'Vector3', 'CFrame', 'UDim', 'UDim2', 'Color3',
  'BrickColor', 'Ray', 'Region3', 'Region3int16', 'TweenInfo', 'Random',
  'DateTime', 'Enum', 'Axes', 'Faces', 'PhysicalProperties', 'NumberRange',
  'NumberSequence', 'NumberSequenceKeypoint', 'ColorSequence',
  'ColorSequenceKeypoint', 'Rect', 'PathWaypoint',
  'string', 'table', 'math', 'os', 'io', 'coroutine', 'utf8', 'bit32',
  'debug', 'task',
  'print', 'warn', 'error', 'assert', 'pcall', 'xpcall', 'ipairs', 'pairs',
  'next', 'select', 'type', 'typeof', 'tostring', 'tonumber', 'unpack',
  'rawget', 'rawset', 'rawequal', 'rawlen', 'setmetatable', 'getmetatable',
  'loadstring', 'load', 'require', 'collectgarbage', 'newproxy', 'wait',
  'spawn', 'delay', 'tick', 'elapsedTime', 'settings', 'UserSettings',
  'getfenv', 'setfenv', 'game', 'plugin', 'Delay', 'Spawn', 'Wait',
  'self',
]);

function isIdentStart(ch) { return /[A-Za-z_]/.test(ch); }
function isIdentPart(ch) { return /[A-Za-z0-9_]/.test(ch); }

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------
function tokenize(src) {
  const tokens = [];
  let i = 0;
  const n = src.length;

  function longBracketLevel(pos) {
    // pos is at '[' — returns level if this is a long-bracket opener [=*[, else -1
    let j = pos + 1;
    let level = 0;
    while (src[j] === '=') { level++; j++; }
    if (src[j] === '[') return { level, end: j + 1 };
    return null;
  }

  function readLongBracket(pos, level) {
    const closer = ']' + '='.repeat(level) + ']';
    const idx = src.indexOf(closer, pos);
    if (idx === -1) return { text: src.slice(pos), end: n };
    return { text: src.slice(pos, idx + closer.length), end: idx + closer.length };
  }

  while (i < n) {
    const ch = src[i];

    // whitespace
    if (/\s/.test(ch)) {
      let j = i;
      while (j < n && /\s/.test(src[j])) j++;
      tokens.push({ type: 'ws', value: src.slice(i, j) });
      i = j;
      continue;
    }

    // comments: -- or --[[ ]]
    if (ch === '-' && src[i + 1] === '-') {
      const maybeLong = src[i + 2] === '[' ? longBracketLevel(i + 2) : null;
      if (maybeLong) {
        const { end } = readLongBracket(maybeLong.end, maybeLong.level);
        tokens.push({ type: 'comment', value: src.slice(i, end) });
        i = end;
      } else {
        let j = i;
        while (j < n && src[j] !== '\n') j++;
        tokens.push({ type: 'comment', value: src.slice(i, j) });
        i = j;
      }
      continue;
    }

    // long strings [[ ]] / [=[ ]=]
    if (ch === '[') {
      const bracket = longBracketLevel(i);
      if (bracket) {
        const { text, end } = readLongBracket(bracket.end, bracket.level);
        tokens.push({ type: 'longstring', value: src.slice(i, end) });
        i = end;
        continue;
      }
    }

    // quoted strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let buf = quote;
      while (j < n && src[j] !== quote) {
        if (src[j] === '\\') { buf += src[j] + (src[j + 1] || ''); j += 2; continue; }
        buf += src[j]; j++;
      }
      buf += quote;
      j++;
      tokens.push({ type: 'string', value: buf });
      i = j;
      continue;
    }

    // numbers
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i;
      while (j < n && /[0-9a-fA-FxX.eE+-]/.test(src[j])) {
        // stop +/- unless right after e/E (exponent)
        if ((src[j] === '+' || src[j] === '-') && !/[eE]/.test(src[j - 1] || '')) break;
        j++;
      }
      tokens.push({ type: 'number', value: src.slice(i, j) });
      i = j;
      continue;
    }

    // identifiers / keywords
    if (isIdentStart(ch)) {
      let j = i;
      while (j < n && isIdentPart(src[j])) j++;
      const word = src.slice(i, j);
      tokens.push({ type: KEYWORDS.has(word) ? 'keyword' : 'name', value: word });
      i = j;
      continue;
    }

    // everything else: operators/symbols, one char at a time
    // (handle common 2-3 char operators so we don't split them awkwardly)
    const three = src.slice(i, i + 3);
    const two = src.slice(i, i + 2);
    if (['...'].includes(three)) { tokens.push({ type: 'sym', value: three }); i += 3; continue; }
    if (['..', '==', '~=', '<=', '>=', '::'].includes(two)) { tokens.push({ type: 'sym', value: two }); i += 2; continue; }
    tokens.push({ type: 'sym', value: ch });
    i++;
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// Name generator
// ---------------------------------------------------------------------------
function makeNameGenerator() {
  const used = new Set();
  const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function randomName() {
    const len = 7 + Math.floor(Math.random() * 6); // 7-12 letters
    let out = '';
    for (let k = 0; k < len; k++) out += LETTERS[Math.floor(Math.random() * LETTERS.length)];
    return out;
  }
  return function next() {
    let name;
    do { name = randomName(); } while (KEYWORDS.has(name) || RESERVED.has(name) || used.has(name));
    used.add(name);
    return name;
  };
}

// ---------------------------------------------------------------------------
// String literal decode/encode (for encryption)
// ---------------------------------------------------------------------------
const ESCAPES = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '\\': '\\', '"': '"', "'": "'", '\n': '\n' };

function decodeLuaQuotedString(tok) {
  // tok includes surrounding quotes
  const quote = tok[0];
  const body = tok.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') {
      const next = body[i + 1];
      if (next in ESCAPES) { out += ESCAPES[next]; i++; continue; }
      if (/[0-9]/.test(next)) {
        let j = i + 1, digits = '';
        while (j < body.length && digits.length < 3 && /[0-9]/.test(body[j])) { digits += body[j]; j++; }
        out += String.fromCharCode(parseInt(digits, 10) % 256);
        i = j - 1;
        continue;
      }
      out += next; i++; continue;
    }
    out += body[i];
  }
  return out;
}

function luaByteArrayLiteral(str, key) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    bytes.push(str.charCodeAt(i) & 0xff ^ key);
  }
  return '{' + bytes.join(',') + '}';
}

// ---------------------------------------------------------------------------
// Main obfuscate()
// ---------------------------------------------------------------------------
function obfuscate(src) {
  const tokens = tokenize(src);

  // 1. drop comments
  const kept = tokens.filter(t => t.type !== 'comment');

  // 2. figure out which `name` tokens are real identifiers to rename
  //    skip anything preceded by `.` or `:` (table field / method access)
  //    skip anything immediately followed by `=` inside a `{ }` table ctor key
  //       is hard to detect perfectly without a parser; we keep the simpler,
  //       safe rule (skip after `.`/`:`) which covers the vast majority of
  //       real scripts correctly.
  const rename = new Map();
  const genName = makeNameGenerator();

  function prevMeaningful(idx) {
    for (let k = idx - 1; k >= 0; k--) {
      if (kept[k].type !== 'ws') return kept[k];
    }
    return null;
  }

  for (let idx = 0; idx < kept.length; idx++) {
    const t = kept[idx];
    if (t.type !== 'name') continue;
    if (RESERVED.has(t.value)) continue;
    const prev = prevMeaningful(idx);
    if (prev && prev.type === 'sym' && (prev.value === '.' || prev.value === ':')) continue; // member access
    if (!rename.has(t.value)) rename.set(t.value, genName());
  }

  // 3. build output, renaming identifiers + encrypting strings
  const DECODER_NAME = genName();
  const KEY = 1 + Math.floor(Math.random() * 254);

  let out = '';
  for (let idx = 0; idx < kept.length; idx++) {
    const t = kept[idx];
    if (t.type === 'ws') { out += ' '; continue; }
    if (t.type === 'name') {
      const prev = prevMeaningful(idx);
      if (prev && prev.type === 'sym' && (prev.value === '.' || prev.value === ':')) {
        out += t.value; // member name, keep as-is
      } else if (rename.has(t.value)) {
        out += rename.get(t.value);
      } else {
        out += t.value;
      }
      continue;
    }
    if (t.type === 'string') {
      const plain = decodeLuaQuotedString(t.value);
      out += `${DECODER_NAME}(${luaByteArrayLiteral(plain, KEY)})`;
      continue;
    }
    // longstring, number, keyword, sym — emit as-is
    out += t.value;
  }

  const decoderDef =
    `local function ${DECODER_NAME}(t) local s={} for i=1,#t do s[i]=string.char(bit32.bxor(t[i],${KEY})) end return table.concat(s) end `;

  return decoderDef + out;
}

module.exports = { obfuscate };

// CLI usage: node obfuscate.js input.lua > output.lua
if (require.main === module) {
  const fs = require('fs');
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node obfuscate.js <file.lua>');
    process.exit(1);
  }
  const src = fs.readFileSync(file, 'utf8');
  process.stdout.write(obfuscate(src));
}
