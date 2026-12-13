'use strict';

/**
 * 零外部依赖 CSV / XLSX 双向读写与 ZIP 打包模块（纯 Node 内置 zlib + Buffer）。
 */
const zlib = require('node:zlib');

const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder('utf-8', { fatal: false });

function toUint8Array(input) {
  if (input instanceof Uint8Array && !Buffer.isBuffer(input)) return input;
  if (Buffer.isBuffer(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('不支持的二进制输入类型');
}

function encodeUtf8(str) {
  return UTF8_ENC.encode(String(str ?? ''));
}

function decodeUtf8(u8) {
  return UTF8_DEC.decode(u8);
}

function decodeTextBuffer(input) {
  const u8 = toUint8Array(input);
  if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(u8).replace(/^\uFEFF/, '');
  }
  if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(u8).replace(/^\uFEFF/, '');
  }
  let text = decodeUtf8(u8);
  if (text.includes('\uFFFD')) {
    try {
      const gbk = new TextDecoder('gb18030').decode(u8);
      if (gbk && (gbk.match(/\uFFFD/g) || []).length < (text.match(/\uFFFD/g) || []).length) {
        text = gbk;
      }
    } catch {}
  }
  return text.replace(/^\uFEFF/, '');
}

function detectDelimiter(text) {
  const firstLine = (String(text || '').split(/\r?\n/, 1)[0]) || '';
  let inQ = false, commas = 0, tabs = 0;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') inQ = !inQ;
    else if (!inQ) {
      if (ch === ',') commas++;
      else if (ch === '\t') tabs++;
    }
  }
  return tabs > commas ? '\t' : ',';
}

function parseCsvText(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  if (!text.trim()) return [];
  const delim = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1].every((c) => !String(c || '').trim())) {
    rows.pop();
  }
  return rows;
}

function csvCell(v) {
  const s = String(v ?? '').replace(/\r?\n/g, ' | ');
  return /[",\n\r\t]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function buildCsvString(headers, rows) {
  const lines = [];
  if (Array.isArray(headers) && headers.length) {
    lines.push(headers.map(csvCell).join(','));
  }
  for (const r of (rows || [])) {
    lines.push((r || []).map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readU16(u8, off) { return u8[off] | (u8[off + 1] << 8); }
function readU32(u8, off) { return (u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16) | (u8[off + 3] << 24)) >>> 0; }
function writeU16(dv, off, val) { dv.setUint16(off, val & 0xffff, true); }
function writeU32(dv, off, val) { dv.setUint32(off, val >>> 0, true); }

function unzipEntriesSync(input) {
  const u8 = toUint8Array(input);
  const minOff = Math.max(0, u8.length - 65558);
  let eocdOff = -1;
  for (let i = u8.length - 22; i >= minOff; i--) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff < 0) throw new Error('非合法 XLSX/ZIP 文件（缺少 ZIP 结尾标记）');

  const totalEntries = readU16(u8, eocdOff + 10);
  const cdSize = readU32(u8, eocdOff + 12);
  const cdOffset = readU32(u8, eocdOff + 16);

  const entries = new Map();
  let ptr = cdOffset;
  const cdEnd = Math.min(u8.length, cdOffset + cdSize);

  for (let idx = 0; idx < totalEntries && ptr + 46 <= cdEnd; idx++) {
    if (readU32(u8, ptr) !== 0x02014b50) break;
    const method = readU16(u8, ptr + 10);
    const compSize = readU32(u8, ptr + 20);
    const nameLen = readU16(u8, ptr + 28);
    const extraLen = readU16(u8, ptr + 30);
    const commentLen = readU16(u8, ptr + 32);
    const localHdrOff = readU32(u8, ptr + 42);
    const fileName = decodeUtf8(u8.subarray(ptr + 46, ptr + 46 + nameLen)).replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (!fileName || fileName.endsWith('/')) continue;
    if (localHdrOff + 30 > u8.length || readU32(u8, localHdrOff) !== 0x04034b50) continue;
    const lNameLen = readU16(u8, localHdrOff + 26);
    const lExtraLen = readU16(u8, localHdrOff + 28);
    const dataStart = localHdrOff + 30 + lNameLen + lExtraLen;
    const dataEnd = Math.min(u8.length, dataStart + compSize);
    const slice = u8.subarray(dataStart, dataEnd);

    entries.set(fileName.toLowerCase(), {
      name: fileName,
      getBytes: () => {
        if (method === 0) return slice;
        if (method === 8) return new Uint8Array(zlib.inflateRawSync(slice));
        throw new Error(`不支持的 ZIP 压缩方式 method=${method}`);
      }
    });
  }
  return entries;
}

function buildZipBuffer(files, compress = true) {
  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = encodeUtf8(String(f.name).replace(/\\/g, '/'));
    const rawBytes = toUint8Array(f.data);
    const crc = crc32(rawBytes);
    const uncompSize = rawBytes.length;

    let compBytes = rawBytes;
    let method = 0;
    if (compress && uncompSize > 64) {
      const deflated = new Uint8Array(zlib.deflateRawSync(rawBytes));
      if (deflated.length < uncompSize) {
        compBytes = deflated;
        method = 8;
      }
    }
    const compSize = compBytes.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    writeU32(ldv, 0, 0x04034b50);
    writeU16(ldv, 4, 20);
    writeU16(ldv, 6, 0x0800);
    writeU16(ldv, 8, method);
    writeU16(ldv, 10, dosTime);
    writeU16(ldv, 12, dosDate);
    writeU32(ldv, 14, crc);
    writeU32(ldv, 18, compSize);
    writeU32(ldv, 22, uncompSize);
    writeU16(ldv, 26, nameBytes.length);
    writeU16(ldv, 28, 0);
    lh.set(nameBytes, 30);

    localChunks.push(lh, compBytes);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(ch.buffer);
    writeU32(cdv, 0, 0x02014b50);
    writeU16(cdv, 4, 20);
    writeU16(cdv, 6, 20);
    writeU16(cdv, 8, 0x0800);
    writeU16(cdv, 10, method);
    writeU16(cdv, 12, dosTime);
    writeU16(cdv, 14, dosDate);
    writeU32(cdv, 16, crc);
    writeU32(cdv, 20, compSize);
    writeU32(cdv, 24, uncompSize);
    writeU16(cdv, 28, nameBytes.length);
    writeU16(cdv, 30, 0);
    writeU16(cdv, 32, 0);
    writeU16(cdv, 34, 0);
    writeU16(cdv, 36, 0);
    writeU32(cdv, 38, 0);
    writeU32(cdv, 42, offset);
    ch.set(nameBytes, 46);

    centralChunks.push(ch);
    offset += lh.length + compSize;
  }

  let cdSize = 0;
  for (const c of centralChunks) cdSize += c.length;

  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  writeU32(edv, 0, 0x06054b50);
  writeU16(edv, 4, 0);
  writeU16(edv, 6, 0);
  writeU16(edv, 8, files.length);
  writeU16(edv, 10, files.length);
  writeU32(edv, 12, cdSize);
  writeU32(edv, 16, offset);
  writeU16(edv, 20, 0);

  const out = Buffer.allocUnsafe(offset + cdSize + 22);
  let pos = 0;
  for (const chunk of localChunks) { out.set(chunk, pos); pos += chunk.length; }
  for (const chunk of centralChunks) { out.set(chunk, pos); pos += chunk.length; }
  out.set(eocd, pos);
  return out;
}

function decodeXmlEntities(str) {
  return String(str || '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, ent) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const cp = parseInt(ent.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    }
    if (ent.startsWith('#')) {
      const cp = parseInt(ent.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    }
    return _;
  });
}

function colLettersToIdx(ref) {
  const m = /^([A-Z]+)/i.exec(String(ref || ''));
  if (!m) return -1;
  const letters = m[1].toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function idxToColLetters(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseXmlAttrs(attrStr) {
  const out = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr || ''))) {
    out[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return out;
}

function parseSharedStringsXml(xml) {
  const out = [];
  const siRe = /<(?:[a-zA-Z0-9_]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?si>/g;
  const tRe = /<(?:[a-zA-Z0-9_]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?t>/g;
  let siM;
  while ((siM = siRe.exec(xml))) {
    const body = siM[1];
    const parts = [];
    let tM;
    tRe.lastIndex = 0;
    while ((tM = tRe.exec(body))) {
      parts.push(decodeXmlEntities(tM[1]));
    }
    out.push(parts.join(''));
  }
  return out;
}

function resolveSheetPaths(workbookXml, relsXml) {
  const relMap = new Map();
  if (relsXml) {
    const relRe = /<Relationship\b([^>]+)\/?>/g;
    let rm;
    while ((rm = relRe.exec(relsXml))) {
      const attrs = parseXmlAttrs(rm[1]);
      if (attrs.Id && attrs.Target) {
        let tgt = attrs.Target.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!tgt.startsWith('xl/')) tgt = 'xl/' + tgt.replace(/^\.\//, '');
        relMap.set(attrs.Id, tgt);
      }
    }
  }
  const sheets = [];
  if (workbookXml) {
    const shRe = /<(?:[a-zA-Z0-9_]+:)?sheet\b([^>]+)\/?>/g;
    let sm;
    while ((sm = shRe.exec(workbookXml))) {
      const attrs = parseXmlAttrs(sm[1]);
      const rid = attrs['r:id'] || attrs.id || '';
      const target = relMap.get(rid) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
      sheets.push({ name: attrs.name || `Sheet${sheets.length + 1}`, path: target });
    }
  }
  return sheets;
}

function parseWorksheetXml(xml, sharedStrings) {
  const rows = [];
  const rowRe = /<(?:[a-zA-Z0-9_]+:)?row\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?row>/g;
  const cellRe = /<(?:[a-zA-Z0-9_]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?c>)/g;
  const vRe = /<(?:[a-zA-Z0-9_]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?v>/;
  const tAllRe = /<(?:[a-zA-Z0-9_]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?t>/g;

  let rm;
  while ((rm = rowRe.exec(xml))) {
    const rowBody = rm[1];
    const rowArr = [];
    let fallbackCol = 0;
    let cm;
    cellRe.lastIndex = 0;
    while ((cm = cellRe.exec(rowBody))) {
      const attrs = parseXmlAttrs(cm[1]);
      const colIdx = attrs.r ? colLettersToIdx(attrs.r) : fallbackCol;
      fallbackCol = colIdx + 1;
      if (colIdx < 0) continue;

      const cellInner = cm[2] || '';
      const cellType = attrs.t || 'n';
      let val = '';

      if (cellType === 'inlineStr') {
        const parts = [];
        let tm;
        tAllRe.lastIndex = 0;
        while ((tm = tAllRe.exec(cellInner))) parts.push(decodeXmlEntities(tm[1]));
        val = parts.join('');
      } else {
        const vm = vRe.exec(cellInner);
        const rawV = vm ? vm[1] : '';
        if (cellType === 's') {
          const si = parseInt(rawV, 10);
          val = Number.isFinite(si) && sharedStrings[si] !== undefined ? sharedStrings[si] : '';
        } else if (cellType === 'b') {
          val = rawV === '1' ? 'TRUE' : 'FALSE';
        } else {
          val = decodeXmlEntities(rawV);
        }
      }
      while (rowArr.length < colIdx) rowArr.push('');
      rowArr[colIdx] = val;
    }
    if (rowArr.some((c) => String(c || '').trim() !== '')) {
      rows.push(rowArr);
    }
  }
  return rows;
}

function parseSpreadsheetBuffer(bufferOrString, fileName = '') {
  if (typeof bufferOrString === 'string') {
    const rows = parseCsvText(bufferOrString);
    return { format: 'csv', fileName, sheets: [{ name: 'Sheet1', rows }], primaryRows: rows };
  }
  const u8 = toUint8Array(bufferOrString);
  const isZipMagic = u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04;
  if (isZipMagic || /\.xlsx$/i.test(fileName)) {
    const entries = unzipEntriesSync(u8);
    const ssEntry = entries.get('xl/sharedstrings.xml');
    const sharedStrings = ssEntry ? parseSharedStringsXml(decodeUtf8(ssEntry.getBytes())) : [];
    const wbEntry = entries.get('xl/workbook.xml');
    const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
    const wbXml = wbEntry ? decodeUtf8(wbEntry.getBytes()) : '';
    const relsXml = relsEntry ? decodeUtf8(relsEntry.getBytes()) : '';
    let sheetDefs = resolveSheetPaths(wbXml, relsXml);
    if (!sheetDefs.length) {
      const fallback = [...entries.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k)).sort();
      sheetDefs = fallback.map((p, idx) => ({ name: `Sheet${idx + 1}`, path: p }));
    }
    const sheets = [];
    for (const def of sheetDefs) {
      const entry = entries.get(def.path.toLowerCase());
      if (!entry) continue;
      const rows = parseWorksheetXml(decodeUtf8(entry.getBytes()), sharedStrings);
      sheets.push({ name: def.name, rows });
    }
    return { format: 'xlsx', fileName, sheets, primaryRows: sheets[0]?.rows || [] };
  }
  const rows = parseCsvText(decodeTextBuffer(u8));
  return { format: 'csv', fileName, sheets: [{ name: 'Sheet1', rows }], primaryRows: rows };
}

function stripIllegalXmlChars(str) {
  return String(str ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

function escapeXml(str) {
  return stripIllegalXmlChars(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSheetName(name, used) {
  let clean = stripIllegalXmlChars(name || 'Sheet')
    .replace(/[\[\]:*?\/\\]/g, '_')
    .trim()
    .slice(0, 31) || 'Sheet';
  let candidate = clean;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suf = `_${n++}`;
    candidate = clean.slice(0, Math.max(1, 31 - suf.length)) + suf;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function buildWorksheetXml(sheet) {
  const headers = Array.isArray(sheet.headers) ? sheet.headers : [];
  const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
  const allRows = headers.length ? [headers, ...rows] : rows;

  const maxCols = Math.max(1, headers.length, ...allRows.map((r) => (r || []).length));
  const colWidths = new Array(maxCols).fill(14);
  for (let rIdx = 0; rIdx < Math.min(allRows.length, 60); rIdx++) {
    const r = allRows[rIdx] || [];
    for (let c = 0; c < r.length; c++) {
      const s = String(r[c] ?? '');
      const cjkCount = (s.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g) || []).length;
      const asciiCount = s.length - cjkCount;
      const w = Math.min(50, Math.max(12, Math.round(cjkCount * 2.1 + asciiCount * 1.15) + 4));
      if (w > colWidths[c]) colWidths[c] = w;
    }
  }

  const colsXml = `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
  const rowXmlParts = [];

  for (let rIdx = 0; rIdx < allRows.length; rIdx++) {
    const rNum = rIdx + 1;
    const isHeader = headers.length > 0 && rIdx === 0;
    const cells = allRows[rIdx] || [];
    const cellXml = [];
    for (let cIdx = 0; cIdx < cells.length; cIdx++) {
      const raw = cells[cIdx];
      if (raw === null || raw === undefined || raw === '') continue;
      const headerStyleIdx = isHeader && Array.isArray(sheet.headerStyles) && Number.isInteger(sheet.headerStyles[cIdx])
        ? sheet.headerStyles[cIdx]
        : (isHeader ? 1 : 0);
      const styleAttr = ` s="${headerStyleIdx}"`;
      const ref = `${idxToColLetters(cIdx)}${rNum}`;
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        cellXml.push(`<c r="${ref}"${styleAttr}><v>${raw}</v></c>`);
      } else {
        cellXml.push(`<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(raw)}</t></is></c>`);
      }
    }
    rowXmlParts.push(`<row r="${rNum}"${isHeader ? ' ht="24" customHeight="1"' : ''}>${cellXml.join('')}</row>`);
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<sheetViews><sheetView workbookViewId="0">${headers.length ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ''}</sheetView></sheetViews>`
    + colsXml
    + `<sheetData>${rowXmlParts.join('')}</sheetData>`
    + `</worksheet>`;
}

function buildXlsxBuffer(sheetsInput) {
  const usedNames = new Set();
  const sheets = (Array.isArray(sheetsInput) && sheetsInput.length ? sheetsInput : [{ name: 'Sheet1', headers: [], rows: [] }])
    .map((s) => ({ ...s, cleanName: sanitizeSheetName(s.name, usedNames) }));

  const files = [];
  const sheetOverrides = sheets.map((_, i) =>
    `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  ).join('');

  files.push({
    name: '[Content_Types].xml',
    data: encodeUtf8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
      + `<Default Extension="xml" ContentType="application/xml"/>`
      + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
      + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
      + sheetOverrides
      + `</Types>`
    )
  });

  files.push({
    name: '_rels/.rels',
    data: encodeUtf8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`
      + `</Relationships>`
    )
  });

  files.push({
    name: 'xl/workbook.xml',
    data: encodeUtf8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
      + `<sheets>${sheets.map((s, i) => `<sheet name="${escapeXml(s.cleanName)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
      + `</workbook>`
    )
  });

  files.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: encodeUtf8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
      + `</Relationships>`
    )
  });

  files.push({
    name: 'xl/styles.xml',
    data: encodeUtf8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<fonts count="4">`
      + `<font><sz val="10"/><name val="Microsoft YaHei"/></font>`
      + `<font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Microsoft YaHei"/></font>`
      + `<font><b/><sz val="10"/><color rgb="FFB91C1C"/><name val="Microsoft YaHei"/></font>`
      + `<font><b/><sz val="10"/><color rgb="FF92400E"/><name val="Microsoft YaHei"/></font>`
      + `</fonts>`
      + `<fills count="5">`
      + `<fill><patternFill patternType="none"/></fill>`
      + `<fill><patternFill patternType="gray125"/></fill>`
      + `<fill><patternFill patternType="solid"><fgColor rgb="FFE8F0FE"/></patternFill></fill>`
      + `<fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/></patternFill></fill>`
      + `<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill>`
      + `</fills>`
      + `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>`
      + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
      + `<cellXfs count="4">`
      + `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`
      + `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>`
      + `<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>`
      + `<xf numFmtId="0" fontId="3" fillId="4" borderId="0" xfId="0" applyFont="1" applyFill="1"/>`
      + `</cellXfs>`
      + `</styleSheet>`
    )
  });

  sheets.forEach((s, i) => {
    files.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: encodeUtf8(buildWorksheetXml(s))
    });
  });

  return buildZipBuffer(files, false);
}

module.exports = {
  parseCsvText,
  buildCsvString,
  parseSpreadsheetBuffer,
  buildXlsxBuffer,
  buildZipBuffer
};
