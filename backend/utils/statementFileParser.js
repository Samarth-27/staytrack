// backend/utils/statementFileParser.js
const zlib = require('zlib');

/**
 * Decode standard XML entities inside XLSX / HTML cells.
 */
function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * Convert an Excel column letter reference (e.g., "A", "AA") to 0-based index.
 */
function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

/**
 * Convert Excel serial day number to DD/MM/YYYY if within valid modern statement range (2000-2040).
 */
function excelSerialToDateStr(num) {
  if (!Number.isFinite(num) || num < 36526 || num > 55000) return String(num);
  // Excel epoch: Dec 30, 1899
  const utcMs = Date.UTC(1899, 11, 30) + Math.floor(num) * 86400000;
  const d = new Date(utcMs);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const frac = num - Math.floor(num);
  if (frac > 0.0001) {
    const totalSec = Math.round(frac * 86400);
    const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const mi = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
  }
  return `${dd}/${mm}/${yyyy}`;
}

/**
 * Minimal pure-Node ZIP reader supporting Deflate (method 8) and Stored (method 0) entries
 * via the End-of-Central-Directory record so .xlsx files work with zero external packages.
 */
function readZipEntries(buffer) {
  const entries = new Map();
  // Locate End of Central Directory signature 0x06054b50 from end
  let eocdOffset = -1;
  const minOff = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOff; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP/XLSX archive header.');
  }

  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let pos = cdOffset;

  for (let i = 0; i < totalEntries && pos + 46 <= buffer.length; i++) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buffer.length) continue;
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const lNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const slice = buffer.subarray(dataStart, dataStart + compSize);

    try {
      if (method === 0) entries.set(name, slice);
      else if (method === 8) entries.set(name, zlib.inflateRawSync(slice));
    } catch (_) {
      // Skip malformed entry
    }
  }
  return entries;
}

/**
 * Extract TSV lines from an Excel .xlsx workbook Buffer.
 */
function extractTextFromXlsxBuffer(buffer) {
  const entries = readZipEntries(buffer);

  // 1. Parse sharedStrings.xml if present
  const sharedStrings = [];
  const ssBuf = entries.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const siMatches = ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g);
    for (const m of siMatches) {
      const tParts = [];
      for (const tm of m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
        tParts.push(decodeXmlEntities(tm[1]));
      }
      sharedStrings.push(tParts.join('').replace(/\s+/g, ' ').trim());
    }
  }

  // 2. Parse all worksheets in ascending order
  const sheetNames = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort();
  if (sheetNames.length === 0) {
    throw new Error('No worksheets found inside .xlsx file.');
  }

  const allLines = [];
  for (const sName of sheetNames) {
    const xml = entries.get(sName).toString('utf8');
    const rowMatches = xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g);

    for (const rm of rowMatches) {
      const rowCells = [];
      let maxIdx = -1;
      const cellMatches = rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g);

      for (const cm of cellMatches) {
        const attrs = cm[1];
        const body = cm[2];
        const refMatch = attrs.match(/\br="([A-Z]+)\d+"/);
        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const styleMatch = attrs.match(/\bs="(\d+)"/);
        const colIdx = refMatch ? colLettersToIndex(refMatch[1]) : rowCells.length;
        const cellType = typeMatch ? typeMatch[1] : '';

        let val = '';
        if (cellType === 'inlineStr') {
          const isMatch = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g);
          val = isMatch ? isMatch.map((x) => decodeXmlEntities(x.replace(/<[^>]+>/g, ''))).join('') : '';
        } else {
          const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
          if (vMatch) {
            const rawVal = decodeXmlEntities(vMatch[1]);
            if (cellType === 's') {
              val = sharedStrings[Number(rawVal)] ?? '';
            } else if (cellType === 'str' || cellType === 'b' || cellType === 'e') {
              val = rawVal;
            } else {
              const numVal = Number(rawVal);
              // Heuristic for Excel serial dates in early columns or date-styled cells
              if (colIdx <= 1 && Number.isFinite(numVal) && numVal >= 40000 && numVal <= 55000 && (styleMatch || rawVal.includes('.'))) {
                val = excelSerialToDateStr(numVal);
              } else {
                val = rawVal;
              }
            }
          }
        }

        rowCells[colIdx] = String(val).replace(/[\r\n\t]+/g, ' ').trim();
        if (colIdx > maxIdx) maxIdx = colIdx;
      }

      if (maxIdx >= 0) {
        const dense = [];
        for (let c = 0; c <= maxIdx; c++) dense.push(rowCells[c] || '');
        if (dense.some(Boolean)) allLines.push(dense.join('\t'));
      }
    }
  }

  return allLines.join('\n');
}

/**
 * Extract TSV lines from HTML <table> exports or SpreadsheetML XML (.xls bank downloads).
 */
function extractTextFromHtmlOrXmlTable(text) {
  const lines = [];
  const rowRegex = /<(?:tr|Row)\b[^>]*>([\s\S]*?)<\/(?:tr|Row)>/gi;
  const cellRegex = /<(?:td|th|Cell)\b[^>]*>([\s\S]*?)<\/(?:td|th|Cell)>/gi;

  for (const rm of text.matchAll(rowRegex)) {
    const cells = [];
    for (const cm of rm[1].matchAll(cellRegex)) {
      const stripped = decodeXmlEntities(cm[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      cells.push(stripped);
    }
    if (cells.some(Boolean)) lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

/**
 * Decode PDF literal string (...) handling escapes & octal sequences.
 */
function decodePdfLiteralString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') { out += '\n'; i++; }
      else if (next === 'r') { out += '\r'; i++; }
      else if (next === 't') { out += '\t'; i++; }
      else if (next === 'b' || next === 'f') { i++; }
      else if (next === '(' || next === ')' || next === '\\') { out += next; i++; }
      else if (/[0-7]/.test(next)) {
        const octMatch = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/);
        out += String.fromCharCode(parseInt(octMatch[0], 8));
        i += octMatch[0].length;
      } else {
        out += next;
        i++;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Parse PDF /ToUnicode CMap tables if present so custom glyph-indexed fonts map back to readable text.
 */
function buildToUnicodeMap(streamTexts) {
  const map = new Map();
  for (const txt of streamTexts) {
    if (!txt.includes('beginbfchar') && !txt.includes('beginbfrange')) continue;
    for (const block of txt.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const pair of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
        const srcHex = pair[1].toUpperCase();
        const dstHex = pair[2];
        let decoded = '';
        for (let i = 0; i + 4 <= dstHex.length; i += 4) {
          decoded += String.fromCharCode(parseInt(dstHex.slice(i, i + 4), 16));
        }
        if (decoded) map.set(srcHex, decoded);
      }
    }
    for (const block of txt.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const r of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
        const start = parseInt(r[1], 16);
        const end = parseInt(r[2], 16);
        const dstStart = parseInt(r[3], 16);
        const width = r[1].length;
        if (end - start <= 256) {
          for (let code = start; code <= end; code++) {
            const key = code.toString(16).toUpperCase().padStart(width, '0');
            map.set(key, String.fromCharCode(dstStart + (code - start)));
          }
        }
      }
    }
  }
  return map;
}

function decodePdfHexString(hex, unicodeMap) {
  const clean = hex.replace(/\s+/g, '').toUpperCase();
  if (!clean) return '';

  // Try mapping via ToUnicode CMap (4-hex or 2-hex codes)
  if (unicodeMap && unicodeMap.size > 0) {
    let mapped = '';
    let matched = true;
    const step = clean.length % 4 === 0 && unicodeMap.has(clean.slice(0, 4)) ? 4 : 2;
    for (let i = 0; i + step <= clean.length; i += step) {
      const code = clean.slice(i, i + step);
      if (unicodeMap.has(code)) mapped += unicodeMap.get(code);
      else if (step === 4 && unicodeMap.has(code.slice(0, 2))) mapped += unicodeMap.get(code.slice(0, 2));
      else { matched = false; break; }
    }
    if (matched && mapped) return mapped;
  }

  // Fallback UTF-16BE / Latin1 ASCII decoding
  if (clean.startsWith('FEFF') || (clean.length >= 4 && clean.length % 4 === 0 && clean.slice(0, 2) === '00')) {
    let out = '';
    for (let i = clean.startsWith('FEFF') ? 4 : 0; i + 4 <= clean.length; i += 4) {
      const chCode = parseInt(clean.slice(i, i + 4), 16);
      if (chCode >= 32) out += String.fromCharCode(chCode);
    }
    if (out) return out;
  }

  let ascii = '';
  for (let i = 0; i + 2 <= clean.length; i += 2) {
    const code = parseInt(clean.slice(i, i + 2), 16);
    if (code >= 32 && code <= 126) ascii += String.fromCharCode(code);
  }
  return ascii;
}

/**
 * Extract aligned text rows from a PDF buffer by decompressing FlateDecode content streams
 * and reconstructing horizontal rows using PDF Tm/Td coordinates.
 */
function extractTextFromPdfBuffer(buffer) {
  const latin = buffer.toString('latin1');
  const streamTexts = [];

  let cursor = 0;
  while (cursor < latin.length) {
    const stIdx = latin.indexOf('stream', cursor);
    if (stIdx === -1) break;
    // Validate keyword boundary (`stream\r\n` or `stream\n`)
    let dataStart = stIdx + 6;
    if (latin[dataStart] === '\r' && latin[dataStart + 1] === '\n') dataStart += 2;
    else if (latin[dataStart] === '\n' || latin[dataStart] === '\r') dataStart += 1;
    else {
      cursor = stIdx + 6;
      continue;
    }

    const endIdx = latin.indexOf('endstream', dataStart);
    if (endIdx === -1) break;

    let sliceEnd = endIdx;
    if (latin[sliceEnd - 1] === '\n') sliceEnd--;
    if (latin[sliceEnd - 1] === '\r') sliceEnd--;

    const dictWindow = latin.slice(Math.max(0, stIdx - 320), stIdx);
    const rawSlice = buffer.subarray(dataStart, sliceEnd);

    let decodedBuf = rawSlice;
    if (/\/FlateDecode/i.test(dictWindow)) {
      try {
        decodedBuf = zlib.inflateSync(rawSlice);
      } catch (_) {
        try {
          decodedBuf = zlib.inflateRawSync(rawSlice);
        } catch (__) {
          decodedBuf = null;
        }
      }
    }

    if (decodedBuf) {
      streamTexts.push(decodedBuf.toString('latin1'));
    }
    cursor = endIdx + 9;
  }

  const unicodeMap = buildToUnicodeMap(streamTexts);
  const allRows = [];

  for (const content of streamTexts) {
    if (!content.includes('BT') || (!content.includes('Tj') && !content.includes('TJ'))) continue;

    // Extract text fragments alongside approximate Y coordinates per page/stream
    const positionedRuns = [];
    for (const btMatch of content.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      const block = btMatch[1];
      let x = 0;
      let y = 0;

      // Tokenize PDF graphics/text operations within BT..ET sequentially
      const opRegex = /(\[(?:[^\[\]]|\([^)]*\)|<[0-9A-Fa-f\s]*>)*\]\s*TJ|\((?:\\.|[^\\()])*\)\s*(?:Tj|'|")|<[0-9A-Fa-f\s]+>\s*(?:Tj|'|")|[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+Tm|[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+T[dD]|\bT\*)/g;

      for (const op of block.matchAll(opRegex)) {
        const tok = op[0];
        if (tok.endsWith('Tm')) {
          const parts = tok.trim().split(/\s+/);
          x = parseFloat(parts[4]) || 0;
          y = parseFloat(parts[5]) || 0;
        } else if (tok.endsWith('Td') || tok.endsWith('TD')) {
          const parts = tok.trim().split(/\s+/);
          x += parseFloat(parts[0]) || 0;
          y += parseFloat(parts[1]) || 0;
        } else if (tok === 'T*') {
          y -= 12;
        } else if (tok.endsWith('TJ')) {
          let piece = '';
          const inner = tok.slice(1, tok.lastIndexOf(']'));
          for (const part of inner.matchAll(/(\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>)/g)) {
            const p = part[0];
            piece += p.startsWith('(')
              ? decodePdfLiteralString(p.slice(1, -1))
              : decodePdfHexString(p.slice(1, -1), unicodeMap);
          }
          if (piece.trim()) {
            positionedRuns.push({ x, y, text: piece.replace(/\s+/g, ' ').trim() });
            x += piece.length * 4;
          }
        } else {
          // Literal or hex Tj/'/"
          const rawStr = tok.replace(/\s*(Tj|'|")\s*$/, '');
          const piece = rawStr.startsWith('(')
            ? decodePdfLiteralString(rawStr.slice(1, -1))
            : decodePdfHexString(rawStr.slice(1, -1), unicodeMap);
          if (piece.trim()) {
            positionedRuns.push({ x, y, text: piece.replace(/\s+/g, ' ').trim() });
            x += piece.length * 4;
          }
        }
      }
    }

    if (positionedRuns.length === 0) continue;

    // Cluster fragments into visual rows by Y coordinate (PDF Y decreases down the page)
    positionedRuns.sort((a, b) => (Math.abs(b.y - a.y) > 3 ? b.y - a.y : a.x - b.x));
    const lines = [];
    for (const run of positionedRuns) {
      const last = lines[lines.length - 1];
      if (!last || Math.abs(last.y - run.y) > 3.5) {
        lines.push({ y: run.y, cells: [run] });
      } else {
        last.cells.push(run);
      }
    }

    for (const line of lines) {
      line.cells.sort((a, b) => a.x - b.x);
      // Merge adjacent runs on same line; separate columns cleanly with tabs
      const textCells = line.cells.map((c) => c.text).filter(Boolean);
      if (textCells.length > 0) allRows.push(textCells.join('\t'));
    }
  }

  return allRows.join('\n');
}

/**
 * Given base64 file data or raw text, detect format (.pdf, .xlsx, .xls, .html, .csv, .tsv, .txt)
 * and convert it into clean delimited statement lines ready for bankReconciler.
 */
function extractStatementTextFromUpload({ fileBase64, fileName = '', statementText = '' }) {
  if (!fileBase64) {
    return {
      format: 'text',
      text: String(statementText || '')
    };
  }

  const base64Clean = String(fileBase64).includes(',')
    ? String(fileBase64).split(',')[1]
    : String(fileBase64);
  const buffer = Buffer.from(base64Clean, 'base64');
  const lowerName = String(fileName || '').toLowerCase();

  // Check magic bytes regardless of file extension
  const isPdf = buffer.slice(0, 4).toString('ascii') === '%PDF' || lowerName.endsWith('.pdf');
  const isZipXlsx = (buffer[0] === 0x50 && buffer[1] === 0x4b) || lowerName.endsWith('.xlsx');

  if (isPdf) {
    const extracted = extractTextFromPdfBuffer(buffer);
    return { format: 'pdf', text: extracted };
  }

  if (isZipXlsx) {
    const extracted = extractTextFromXlsxBuffer(buffer);
    return { format: 'xlsx', text: extracted };
  }

  // Decode remaining formats (.xls HTML/XML, .csv, .tsv, .txt)
  const utf8Str = buffer.toString('utf8');
  if (/<table|<tr|<Row|<Workbook/i.test(utf8Str)) {
    const extracted = extractTextFromHtmlOrXmlTable(utf8Str);
    return { format: lowerName.endsWith('.xls') ? 'xls-table' : 'html-table', text: extracted };
  }

  // Reject genuine binary legacy OLE2 .xls (D0 CF 11 E0) with a helpful message
  if (buffer.length >= 4 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    throw new Error('Legacy binary .xls format detected. Please save the workbook as .xlsx, .csv, or .pdf in Excel/Bank portal and re-upload.');
  }

  return { format: 'csv', text: utf8Str };
}

module.exports = {
  extractStatementTextFromUpload,
  extractTextFromXlsxBuffer,
  extractTextFromPdfBuffer,
  extractTextFromHtmlOrXmlTable
};
