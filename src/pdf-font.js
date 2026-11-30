/**
 * PDF Font Engine:
 * - TrueType / TTC parser & glyph subsetter (supports uploaded .ttf/.otf/TTC fonts)
 * - Canvas-based glyph width measurement & outline tracer (so any CSS/web/system font renders accurately in PDF)
 * - /ToUnicode CMap & /W width array builders
 */

function readU16(bytes, off) {
    return (bytes[off] << 8) | bytes[off + 1];
}

function readI16(bytes, off) {
    const v = (bytes[off] << 8) | bytes[off + 1];
    return v >= 0x8000 ? v - 0x10000 : v;
}

function readU32(bytes, off) {
    return ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
}

function writeU16(buf, off, val) {
    buf[off] = (val >>> 8) & 0xff;
    buf[off + 1] = val & 0xff;
}

function writeI16(buf, off, val) {
    const v = val < 0 ? val + 0x10000 : val;
    writeU16(buf, off, v);
}

function writeU32(buf, off, val) {
    buf[off] = (val >>> 24) & 0xff;
    buf[off + 1] = (val >>> 16) & 0xff;
    buf[off + 2] = (val >>> 8) & 0xff;
    buf[off + 3] = val & 0xff;
}

function tagToStr(bytes, off) {
    return String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
}

function strToTag(buf, off, str) {
    for (let i = 0; i < 4; i++) {
        buf[off + i] = str.charCodeAt(i) & 0xff;
    }
}

export function fallbackCharWidthEm(ch) {
    const code = ch.charCodeAt(0);
    if (code <= 0x007f) {
        if (ch === ' ') return 0.28;
        if ('iIl1|!.,;:\'"`()[]{} '.includes(ch)) return 0.34;
        if ('mwMW@%'.includes(ch)) return 0.78;
        if (ch >= 'A' && ch <= 'Z') return 0.64;
        return 0.54;
    }
    // Fullwidth CJK punctuation, curly quotes, em-dash, ellipsis
    if (code === 0x201c || code === 0x201d || code === 0x2018 || code === 0x2019) {
        return 1.0;
    }
    if (code === 0x2014 || code === 0x2026) {
        return 1.0;
    }
    return 1.0;
}

/**
 * Parse a TrueType / TTC binary into table map and glyph lookup functions.
 * Returns null if not a TrueType `glyf` font (e.g., CFF-only OTF or WOFF2).
 */
export function parseTrueTypeFont(rawBytes) {
    if (!(rawBytes instanceof Uint8Array) || rawBytes.byteLength < 64) return null;
    let fontOffset = 0;
    const magic = tagToStr(rawBytes, 0);
    if (magic === 'ttcf') {
        const numFonts = readU32(rawBytes, 8);
        if (numFonts < 1 || 16 > rawBytes.byteLength) return null;
        fontOffset = readU32(rawBytes, 12);
    }
    if (fontOffset + 12 > rawBytes.byteLength) return null;
    const sfntVer = readU32(rawBytes, fontOffset);
    if (sfntVer !== 0x00010000 && sfntVer !== 0x74727565) {
        return null; // Not TrueType outlines
    }

    const numTables = readU16(rawBytes, fontOffset + 4);
    const tables = {};
    let pos = fontOffset + 12;
    for (let i = 0; i < numTables; i++) {
        if (pos + 16 > rawBytes.byteLength) break;
        const tag = tagToStr(rawBytes, pos);
        const off = readU32(rawBytes, pos + 8);
        const len = readU32(rawBytes, pos + 12);
        if (off + len <= rawBytes.byteLength) {
            tables[tag] = rawBytes.subarray(off, off + len);
        }
        pos += 16;
    }

    if (!tables.head || !tables.hhea || !tables.maxp || !tables.hmtx || !tables.loca || !tables.glyf || !tables.cmap) {
        return null;
    }

    const head = tables.head;
    const upm = readU16(head, 18) || 1000;
    const locFmt = readI16(head, 50);
    const numHMetrics = readU16(tables.hhea, 34);
    const numGlyphs = readU16(tables.maxp, 4);
    const ascent = readI16(tables.hhea, 4);
    const descent = readI16(tables.hhea, 6);

    const cmap = tables.cmap;
    const numSub = readU16(cmap, 2);
    let f4Off = -1;
    let f12Off = -1;
    for (let i = 0; i < numSub; i++) {
        const soff = readU32(cmap, 4 + i * 8 + 4);
        if (soff + 2 <= cmap.byteLength) {
            const fmt = readU16(cmap, soff);
            if (fmt === 12) f12Off = soff;
            else if (fmt === 4 && f4Off === -1) f4Off = soff;
        }
    }

    let getGid = () => 0;
    if (f12Off !== -1) {
        const numGroups = readU32(cmap, f12Off + 12);
        const groups = [];
        let gp = f12Off + 16;
        for (let i = 0; i < numGroups && gp + 12 <= cmap.byteLength; i++) {
            groups.push([readU32(cmap, gp), readU32(cmap, gp + 4), readU32(cmap, gp + 8)]);
            gp += 12;
        }
        getGid = (code) => {
            let lo = 0, hi = groups.length - 1;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                const [sc, ec, sg] = groups[mid];
                if (code < sc) hi = mid - 1;
                else if (code > ec) lo = mid + 1;
                else return sg + (code - sc);
            }
            return 0;
        };
    } else if (f4Off !== -1) {
        const segCount = readU16(cmap, f4Off + 6) >> 1;
        const endPos = f4Off + 14;
        const startPos = endPos + segCount * 2 + 2;
        const deltaPos = startPos + segCount * 2;
        const rangePos = deltaPos + segCount * 2;
        getGid = (code) => {
            if (code > 0xffff) return 0;
            for (let i = 0; i < segCount; i++) {
                const ec = readU16(cmap, endPos + i * 2);
                if (code <= ec) {
                    const sc = readU16(cmap, startPos + i * 2);
                    if (code < sc) return 0;
                    const ro = readU16(cmap, rangePos + i * 2);
                    const delta = readI16(cmap, deltaPos + i * 2);
                    if (ro === 0) return (code + delta) & 0xffff;
                    const idxOff = rangePos + i * 2 + ro + (code - sc) * 2;
                    if (idxOff + 2 > cmap.byteLength) return 0;
                    const gid = readU16(cmap, idxOff);
                    return gid === 0 ? 0 : (gid + delta) & 0xffff;
                }
            }
            return 0;
        };
    }

    const hmtx = tables.hmtx;
    const loca = tables.loca;
    const glyf = tables.glyf;

    const getAdvance1000 = (gid) => {
        const idx = Math.min(gid, Math.max(0, numHMetrics - 1));
        const rawW = idx * 4 + 2 <= hmtx.byteLength ? readU16(hmtx, idx * 4) : upm;
        return Math.round((rawW * 1000) / upm);
    };

    const getGlyphSlice = (gid) => {
        if (gid < 0 || gid >= numGlyphs) return new Uint8Array(0);
        let o1 = 0, o2 = 0;
        if (locFmt === 0) {
            if (gid * 2 + 4 > loca.byteLength) return new Uint8Array(0);
            o1 = readU16(loca, gid * 2) * 2;
            o2 = readU16(loca, gid * 2 + 2) * 2;
        } else {
            if (gid * 4 + 8 > loca.byteLength) return new Uint8Array(0);
            o1 = readU32(loca, gid * 4);
            o2 = readU32(loca, gid * 4 + 4);
        }
        if (o2 <= o1 || o2 > glyf.byteLength) return new Uint8Array(0);
        return glyf.subarray(o1, o2);
    };

    return {
        upm,
        ascent: Math.round((ascent * 1000) / upm),
        descent: Math.round((descent * 1000) / upm),
        getGid,
        getAdvance1000,
        getGlyphSlice
    };
}

/**
 * Pack a minimal, valid TrueType font binary from raw glyf slices (or traced contours).
 */
export function packTrueTypeBinary(glyphRecords, upm = 1000, ascent = 850, descent = -150) {
    const numGlyphs = glyphRecords.length;
    const paddedSlices = glyphRecords.map(g => {
        const raw = g.rawSlice || new Uint8Array(0);
        const pad = (4 - (raw.byteLength % 4)) % 4;
        if (pad === 0) return raw;
        const out = new Uint8Array(raw.byteLength + pad);
        out.set(raw, 0);
        return out;
    });

    const glyfLen = paddedSlices.reduce((s, a) => s + a.byteLength, 0);
    const glyfTable = new Uint8Array(glyfLen);
    const locaTable = new Uint8Array((numGlyphs + 1) * 4);
    let gOff = 0;
    for (let i = 0; i < numGlyphs; i++) {
        writeU32(locaTable, i * 4, gOff);
        glyfTable.set(paddedSlices[i], gOff);
        gOff += paddedSlices[i].byteLength;
    }
    writeU32(locaTable, numGlyphs * 4, gOff);

    const hmtxTable = new Uint8Array(numGlyphs * 4);
    for (let i = 0; i < numGlyphs; i++) {
        const advUnits = Math.round((glyphRecords[i].adv1000 * upm) / 1000);
        const slice = glyphRecords[i].rawSlice;
        const lsb = (slice && slice.byteLength >= 4) ? readI16(slice, 2) : 0;
        writeU16(hmtxTable, i * 4, advUnits);
        writeI16(hmtxTable, i * 4 + 2, lsb);
    }

    const headTable = new Uint8Array(54);
    writeU32(headTable, 0, 0x00010000);
    writeU32(headTable, 4, 0x00010000);
    writeU32(headTable, 12, 0x5F0F3CF5);
    writeU16(headTable, 16, 0x000B);
    writeU16(headTable, 18, upm);
    writeI16(headTable, 36, -250);
    writeI16(headTable, 38, -200);
    writeI16(headTable, 40, upm);
    writeI16(headTable, 42, Math.round(upm * 0.9));
    writeU16(headTable, 46, 8);
    writeI16(headTable, 48, 2);
    writeI16(headTable, 50, 1); // long loca format

    const hheaTable = new Uint8Array(36);
    writeU32(hheaTable, 0, 0x00010000);
    writeI16(hheaTable, 4, Math.round((ascent * upm) / 1000));
    writeI16(hheaTable, 6, Math.round((descent * upm) / 1000));
    writeU16(hheaTable, 10, upm);
    writeI16(hheaTable, 18, 1);
    writeU16(hheaTable, 34, numGlyphs);

    const maxpTable = new Uint8Array(32);
    writeU32(maxpTable, 0, 0x00010000);
    writeU16(maxpTable, 4, numGlyphs);
    writeU16(maxpTable, 6, 1200);
    writeU16(maxpTable, 8, 64);
    writeU16(maxpTable, 16, 1);

    const postTable = new Uint8Array(32);
    writeU32(postTable, 0, 0x00030000);
    writeI16(postTable, 8, -100);
    writeI16(postTable, 10, 50);

    // Minimal valid cmap format 4
    const cmapTable = new Uint8Array(36);
    writeU16(cmapTable, 2, 1);
    writeU16(cmapTable, 4, 3);
    writeU16(cmapTable, 6, 1);
    writeU32(cmapTable, 8, 12);
    writeU16(cmapTable, 12, 4);
    writeU16(cmapTable, 14, 24);
    writeU16(cmapTable, 18, 2);
    writeU16(cmapTable, 20, 2);
    writeU16(cmapTable, 26, 0xFFFF);
    writeU16(cmapTable, 30, 0xFFFF);
    writeU16(cmapTable, 32, 1);

    const tables = [
        ['cmap', cmapTable],
        ['glyf', glyfTable],
        ['head', headTable],
        ['hhea', hheaTable],
        ['hmtx', hmtxTable],
        ['loca', locaTable],
        ['maxp', maxpTable],
        ['post', postTable],
    ];

    const numT = tables.length;
    let sr = 1, es = 0;
    while (sr * 2 <= numT) {
        sr *= 2;
        es += 1;
    }
    sr *= 16;
    const rs = numT * 16 - sr;

    const headerLen = 12 + numT * 16;
    const totalTableBytes = tables.reduce((s, [, buf]) => s + buf.byteLength + ((4 - (buf.byteLength % 4)) % 4), 0);
    const out = new Uint8Array(headerLen + totalTableBytes);

    writeU32(out, 0, 0x00010000);
    writeU16(out, 4, numT);
    writeU16(out, 6, sr);
    writeU16(out, 8, es);
    writeU16(out, 10, rs);

    let dataOff = headerLen;
    for (let i = 0; i < numT; i++) {
        const [tag, buf] = tables[i];
        const entOff = 12 + i * 16;
        strToTag(out, entOff, tag);
        writeU32(out, entOff + 4, 0);
        writeU32(out, entOff + 8, dataOff);
        writeU32(out, entOff + 12, buf.byteLength);
        out.set(buf, dataOff);
        dataOff += buf.byteLength + ((4 - (buf.byteLength % 4)) % 4);
    }

    return out;
}

/**
 * Trace a binary alpha grid into TrueType glyf slice bytes.
 */
function encodeContoursToGlyfSlice(contours) {
    if (!contours || contours.length === 0) return new Uint8Array(0);
    let xmin = 32767, ymin = 32767, xmax = -32768, ymax = -32768;
    const endPts = [];
    const allPts = [];
    for (const c of contours) {
        for (const pt of c) {
            if (pt[0] < xmin) xmin = pt[0];
            if (pt[1] < ymin) ymin = pt[1];
            if (pt[0] > xmax) xmax = pt[0];
            if (pt[1] > ymax) ymax = pt[1];
            allPts.push(pt);
        }
        endPts.push(allPts.length - 1);
    }

    const totalPts = allPts.length;
    const size = 10 + endPts.length * 2 + 2 + totalPts * 5;
    const buf = new Uint8Array(size);
    writeI16(buf, 0, contours.length);
    writeI16(buf, 2, xmin);
    writeI16(buf, 4, ymin);
    writeI16(buf, 6, xmax);
    writeI16(buf, 8, ymax);

    let pos = 10;
    for (const ep of endPts) {
        writeU16(buf, pos, ep);
        pos += 2;
    }
    writeU16(buf, pos, 0); // instructionLength = 0
    pos += 2;

    const flagPos = pos;
    const xPosStart = flagPos + totalPts;
    const yPosStart = xPosStart + totalPts * 2;
    let px = 0, py = 0;
    for (let i = 0; i < totalPts; i++) {
        const [x, y, onCurve] = allPts[i];
        buf[flagPos + i] = onCurve ? 1 : 0;
        writeI16(buf, xPosStart + i * 2, x - px);
        writeI16(buf, yPosStart + i * 2, y - py);
        px = x;
        py = y;
    }
    return buf;
}

function traceAlphaGridToContours(grid, w, h, scale, offsetX, baselineY) {
    const inside = (x, y) => (x >= 0 && x < w && y >= 0 && y < h) ? grid[y * w + x] : 0;
    const adj = new Map();
    const vKey = (x, y) => (y << 10) | x;
    const addEdge = (x1, y1, x2, y2) => {
        const k = vKey(x1, y1);
        let list = adj.get(k);
        if (!list) {
            list = [];
            adj.set(k, list);
        }
        list.push(vKey(x2, y2));
    };

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (!inside(x, y)) continue;
            if (!inside(x - 1, y)) addEdge(x, y + 1, x, y);
            if (!inside(x, y - 1)) addEdge(x, y, x + 1, y);
            if (!inside(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1);
            if (!inside(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1);
        }
    }

    const contours = [];
    for (const [startKey, list] of adj.entries()) {
        while (list.length > 0) {
            const loop = [];
            let cur = startKey;
            while (true) {
                const cx = cur & 0x3ff;
                const cy = cur >>> 10;
                loop.push([cx, cy]);
                const nextList = adj.get(cur);
                if (!nextList || nextList.length === 0) break;
                cur = nextList.pop();
                if (cur === startKey) break;
            }
            if (loop.length < 4) continue;

            const corners = [];
            const n = loop.length;
            for (let i = 0; i < n; i++) {
                const p = loop[(i - 1 + n) % n];
                const c = loop[i];
                const nx = loop[(i + 1) % n];
                if ((c[0] - p[0]) * (nx[1] - c[1]) !== (c[1] - p[1]) * (nx[0] - c[0])) {
                    corners.push(c);
                }
            }
            if (corners.length < 3) continue;

            const pts = [];
            const cn = corners.length;
            for (let i = 0; i < cn; i++) {
                const p = corners[(i - 1 + cn) % cn];
                const c = corners[i];
                const nx = corners[(i + 1) % cn];
                const d1 = Math.abs(c[0] - p[0]) + Math.abs(c[1] - p[1]);
                const d2 = Math.abs(nx[0] - c[0]) + Math.abs(nx[1] - c[1]);
                const tx = Math.round((c[0] - offsetX) * scale);
                const ty = Math.round((baselineY - c[1]) * scale);
                pts.push([tx, ty, (d1 >= 3 && d2 >= 3) ? 1 : 0]);
            }
            contours.push(pts);
        }
    }
    return contours;
}

/**
 * Build a /ToUnicode CMap stream mapping GID (1..N) -> Unicode code point.
 */
export function buildToUnicodeCMap(gidToChar) {
    const lines = [
        '/CIDInit /ProcSet findresource begin',
        '12 dict begin',
        'begincmap',
        '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
        '/CMapName /Adobe-Identity-UCS def',
        '/CMapType 2 def',
        '1 begincodespacerange',
        '<0000> <FFFF>',
        'endcodespacerange'
    ];
    for (let i = 1; i < gidToChar.length; i += 100) {
        const end = Math.min(gidToChar.length, i + 100);
        lines.push(`${end - i} beginbfchar`);
        for (let gid = i; gid < end; gid++) {
            const ch = gidToChar[gid];
            const gidHex = gid.toString(16).padStart(4, '0').toUpperCase();
            let uniHex = '';
            for (let k = 0; k < ch.length; k++) {
                uniHex += ch.charCodeAt(k).toString(16).padStart(4, '0').toUpperCase();
            }
            lines.push(`<${gidHex}> <${uniHex || '0020'}>`);
        }
        lines.push('endbfchar');
    }
    lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
    return lines.join('\n');
}

export function buildPdfWidthArray(advances) {
    if (!advances || advances.length === 0) return '[ ]';
    return `[ 0 [ ${advances.join(' ')} ] ]`;
}

export async function deflateBytes(u8) {
    if (typeof CompressionStream === 'undefined') {
        return { bytes: u8, compressed: false };
    }
    try {
        const cs = new CompressionStream('deflate');
        const writer = cs.writable.getWriter();
        writer.write(u8);
        writer.close();
        const ab = await new Response(cs.readable).arrayBuffer();
        const out = new Uint8Array(ab);
        if (out.byteLength > 0 && out.byteLength < u8.byteLength) {
            return { bytes: out, compressed: true };
        }
    } catch {}
    return { bytes: u8, compressed: false };
}

/**
 * Create a Canvas-backed font measurer & optional glyph tracer for any CSS font-family.
 */
export function createFontMeasurer(cssFontFamily, parsedTtf = null) {
    const widthCache = new Map();
    let ctx = null;
    if (typeof document !== 'undefined') {
        try {
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = 64;
            ctx = canvas.getContext('2d');
            if (ctx) {
                ctx.font = `100px ${cssFontFamily}`;
            }
        } catch {
            ctx = null;
        }
    }

    const getCharWidth1000 = (ch) => {
        if (widthCache.has(ch)) return widthCache.get(ch);
        let w = 1000;
        if (parsedTtf) {
            const gid = parsedTtf.getGid(ch.codePointAt(0));
            if (gid > 0) {
                w = parsedTtf.getAdvance1000(gid);
                widthCache.set(ch, w);
                return w;
            }
        }
        if (ctx) {
            const m = ctx.measureText(ch);
            if (m && Number.isFinite(m.width) && m.width > 0) {
                w = Math.round(m.width * 10);
                widthCache.set(ch, w);
                return w;
            }
        }
        w = Math.round(fallbackCharWidthEm(ch) * 1000);
        widthCache.set(ch, w);
        return w;
    };

    const measurePt = (str, fontSizePt) => {
        let total1000 = 0;
        for (const ch of String(str || '')) {
            total1000 += getCharWidth1000(ch);
        }
        return (total1000 / 1000) * fontSizePt;
    };

    return {
        cssFontFamily,
        hasCanvas: Boolean(ctx),
        getCharWidth1000,
        measurePt
    };
}

/**
 * Trace all used characters from a Canvas context into a compact TrueType subset binary.
 * Returns null if Canvas is unavailable or glyphs appear blank.
 */
export function buildTracedTrueTypeSubset(chars, cssFontFamily, measurer) {
    if (typeof document === 'undefined' || !measurer?.hasCanvas) return null;
    const cell = 56;
    const fontPx = 44;
    const cols = 16;
    const batchSize = 256;
    const scale = 1000 / fontPx;
    const baselineY = 46;
    const offsetX = 2;

    const canvas = document.createElement('canvas');
    canvas.width = cols * cell;
    canvas.height = Math.ceil(Math.min(chars.length, batchSize) / cols) * cell;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const glyphRecords = [{ adv1000: 1000, rawSlice: new Uint8Array(0) }]; // GID 0 = .notdef
    let nonEmptyGlyphs = 0;

    for (let start = 0; start < chars.length; start += batchSize) {
        const slice = chars.slice(start, start + batchSize);
        const rows = Math.ceil(slice.length / cols);
        const h = rows * cell;
        if (canvas.height !== h) canvas.height = h;

        ctx.clearRect(0, 0, canvas.width, h);
        ctx.fillStyle = '#ffffff';
        ctx.font = `${fontPx}px ${cssFontFamily}`;
        ctx.textBaseline = 'alphabetic';

        for (let i = 0; i < slice.length; i++) {
            const col = i % cols;
            const row = Math.floor(i / cols);
            ctx.fillText(slice[i], col * cell + offsetX, row * cell + baselineY);
        }

        const imgData = ctx.getImageData(0, 0, canvas.width, h).data;
        const stride = canvas.width * 4;

        for (let i = 0; i < slice.length; i++) {
            const ch = slice[i];
            const adv1000 = measurer.getCharWidth1000(ch);
            if (/^\s$/.test(ch)) {
                glyphRecords.push({ adv1000, rawSlice: new Uint8Array(0) });
                continue;
            }
            const col = i % cols;
            const row = Math.floor(i / cols);
            const x0 = col * cell;
            const y0 = row * cell;
            const grid = new Uint8Array(cell * cell);
            let inkCount = 0;
            for (let cy = 0; cy < cell; cy++) {
                const rowOff = (y0 + cy) * stride + x0 * 4;
                for (let cx = 0; cx < cell; cx++) {
                    const a = imgData[rowOff + cx * 4 + 3];
                    if (a >= 108) {
                        grid[cy * cell + cx] = 1;
                        inkCount++;
                    }
                }
            }
            if (inkCount === 0) {
                glyphRecords.push({ adv1000, rawSlice: new Uint8Array(0) });
            } else {
                const contours = traceAlphaGridToContours(grid, cell, cell, scale, offsetX, baselineY);
                const rawSlice = encodeContoursToGlyfSlice(contours);
                if (rawSlice.byteLength > 0) nonEmptyGlyphs++;
                glyphRecords.push({ adv1000, rawSlice });
            }
        }
    }

    if (nonEmptyGlyphs === 0) return null;
    return {
        ttfBytes: packTrueTypeBinary(glyphRecords, 1000, 850, -150),
        advances: glyphRecords.map(g => g.adv1000)
    };
}

/**
 * Subset a parsed TrueType font to only the provided unique characters.
 * Note: composite glyphs are resolved only when simple; if any needed glyph is composite, falls back cleanly.
 */
export function buildParsedTrueTypeSubset(chars, parsedTtf) {
    if (!parsedTtf) return null;
    const glyphRecords = [{ adv1000: 1000, rawSlice: new Uint8Array(0) }];
    for (const ch of chars) {
        const gid = parsedTtf.getGid(ch.codePointAt(0));
        if (gid <= 0) {
            return null; // Missing glyph in uploaded font -> let Canvas tracer handle mixed fallback cleanly
        }
        const adv1000 = parsedTtf.getAdvance1000(gid);
        const slice = parsedTtf.getGlyphSlice(gid);
        if (slice.byteLength >= 2 && readI16(slice, 0) < 0) {
            return null; // Composite glyph -> fall back to Canvas tracer for 100% compatibility
        }
        glyphRecords.push({ adv1000, rawSlice: slice });
    }
    return {
        ttfBytes: packTrueTypeBinary(glyphRecords, parsedTtf.upm, parsedTtf.ascent, parsedTtf.descent),
        advances: glyphRecords.map(g => g.adv1000)
    };
}

/**
 * Determine fallback standard CID PostScript font name when running without DOM Canvas (e.g., unit tests).
 */
export function resolveFallbackCidFontMeta(fontMode, cssFontFamily) {
    const famLower = String(cssFontFamily || '').toLowerCase();
    if (fontMode === 'kai' || /kaiti|wenkai|楷/.test(famLower)) {
        return { psName: 'STKaitiSC-Regular', flags: 6 };
    }
    if (fontMode === 'fangsong' || /fangsong|仿宋/.test(famLower)) {
        return { psName: 'STFangsong', flags: 6 };
    }
    if (fontMode === 'sans' || /pingfang|heiti|yahei|sans|黑体|苹方|微软雅黑/.test(famLower)) {
        return { psName: 'PingFangSC-Regular', flags: 4 };
    }
    return { psName: 'STSongti-SC-Regular', flags: 6 };
}
