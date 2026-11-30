import { settings } from './settings.js';
import { downloadFile } from './utils.js';
import { buildPdfFontConfigAsync } from './fonts.js';
import {
    fallbackCharWidthEm,
    parseTrueTypeFont,
    createFontMeasurer,
    buildParsedTrueTypeSubset,
    buildTracedTrueTypeSubset,
    buildToUnicodeCMap,
    buildPdfWidthArray,
    deflateBytes,
    resolveFallbackCidFontMeta,
} from './pdf-font.js';
import {
    HTML_THEME_PRESETS,
    normalizeHtmlThemeId,
    detectTavernThemeColors,
} from './themes.js';
import { scanChatState, parseMessage } from './rules.js';
import { getExportLayers, buildRangeLabel } from './range.js';
import { resolveAvatarUrlForMessage, fetchAvatarDataUrl } from './export-html.js';

// Mobile portrait dimensions in PDF points (1pt = 1/72 inch, exact 9:16 iPhone screen aspect)
const PAGE_W = 375;
const PAGE_H = 667;
const PAD_X = 20;
const PAD_TOP = 32;
const PAD_BOTTOM = 26;
const FOOTER_H = 24;
const CONTENT_W = PAGE_W - PAD_X * 2;

function asciiBytes(str) {
    const len = str.length;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        out[i] = str.charCodeAt(i) & 0xff;
    }
    return out;
}

function dataUrlToUint8Array(dataUrl) {
    const base64Idx = dataUrl.indexOf(';base64,');
    if (base64Idx === -1) return new Uint8Array(0);
    const b64 = dataUrl.slice(base64Idx + 8);
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
}

function decodeHtmlEntities(str) {
    return String(str || '')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&nbsp;/g, ' ');
}

/**
 * Convert CSS hex or rgb() color string to normalized PDF RGB triple "r g b" (0.000 - 1.000).
 */
function cssColorToPdfRgb(colorStr, fallbackHex = '#000000') {
    const s = String(colorStr || '').trim();
    let r = 0, g = 0, b = 0;
    const hexMatch = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hexMatch) {
        const h = hexMatch[1];
        if (h.length === 3) {
            r = parseInt(h[0] + h[0], 16);
            g = parseInt(h[1] + h[1], 16);
            b = parseInt(h[2] + h[2], 16);
        } else {
            r = parseInt(h.slice(0, 2), 16);
            g = parseInt(h.slice(2, 4), 16);
            b = parseInt(h.slice(4, 6), 16);
        }
    } else {
        const rgbMatch = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
        if (rgbMatch) {
            r = Number(rgbMatch[1]);
            g = Number(rgbMatch[2]);
            b = Number(rgbMatch[3]);
        } else if (fallbackHex && fallbackHex !== colorStr) {
            return cssColorToPdfRgb(fallbackHex, '#000000');
        }
    }
    const rf = Math.max(0, Math.min(1, r / 255)).toFixed(3);
    const gf = Math.max(0, Math.min(1, g / 255)).toFixed(3);
    const bf = Math.max(0, Math.min(1, b / 255)).toFixed(3);
    return `${rf} ${gf} ${bf}`;
}

/**
 * Encode a JavaScript string to UTF-16BE hex string <...> for PDF Type0 /Identity-H & /UniGB-UTF16-H fonts.
 */
function toUtf16BeHex(str) {
    const s = String(str || '');
    let hex = '<';
    for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        hex += code.toString(16).padStart(4, '0').toUpperCase();
    }
    hex += '>';
    return hex;
}

function measureCharWidthPt(ch, fontSizePt, measurer = null) {
    if (measurer) {
        return (measurer.getCharWidth1000(ch) / 1000) * fontSizePt;
    }
    return fallbackCharWidthEm(ch) * fontSizePt;
}

function measureTextWidthPt(str, fontSizePt, measurer = null) {
    if (measurer) {
        return measurer.measurePt(str, fontSizePt);
    }
    let em = 0;
    const s = String(str || '');
    for (const ch of s) {
        em += fallbackCharWidthEm(ch);
    }
    return em * fontSizePt;
}

const PUNCT_NO_START = new Set([
    '，', '。', '！', '？', '、', '；', '：', '”', '’', '）', '】', '》', '〉', '」', '』', '…', '—',
    ',', '.', '!', '?', ';', ':', ')', ']', '}'
]);

function truncateSingleLinePt(text, maxWidthPt, fontSizePt, measurer = null) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (measureTextWidthPt(clean, fontSizePt, measurer) <= maxWidthPt) return clean;
    const ellipsisW = measureTextWidthPt('…', fontSizePt, measurer);
    let out = '';
    let w = 0;
    for (const ch of clean) {
        const cw = measureCharWidthPt(ch, fontSizePt, measurer);
        if (w + cw + ellipsisW > maxWidthPt) break;
        out += ch;
        w += cw;
    }
    return out + '…';
}

function wrapPlainLinesPt(text, maxWidthPt, fontSizePt, measurer = null) {
    const rawLines = String(text || '').split('\n');
    const out = [];
    for (const raw of rawLines) {
        const line = raw.trimEnd();
        if (!line) {
            out.push('');
            continue;
        }
        let cur = '';
        let curW = 0;
        for (const ch of line) {
            const cw = measureCharWidthPt(ch, fontSizePt, measurer);
            if (curW + cw > maxWidthPt && cur.length > 0 && !PUNCT_NO_START.has(ch)) {
                out.push(cur);
                cur = ch;
                curW = cw;
            } else {
                cur += ch;
                curW += cw;
            }
        }
        if (cur) out.push(cur);
    }
    return out;
}

/**
 * Tokenize paragraph into styled inline spans (**bold**, *italic*, “quote”).
 */
function parseRichInlineSpans(text, themeVars) {
    const spans = [];
    const tokenRe = /(\*\*[\s\S]+?\*\*|\*[^\*\n]+?\*|“[^“”\n]+”)/g;
    let lastIdx = 0;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
        if (m.index > lastIdx) {
            spans.push({
                text: text.slice(lastIdx, m.index),
                bold: false,
                italic: false,
                color: themeVars.text
            });
        }
        const raw = m[0];
        if (raw.startsWith('**') && raw.endsWith('**')) {
            spans.push({
                text: raw.slice(2, -2),
                bold: true,
                italic: false,
                color: themeVars.text
            });
        } else if (raw.startsWith('*') && raw.endsWith('*')) {
            const emColor = (themeVars.em && themeVars.em !== 'inherit') ? themeVars.em : themeVars.text;
            spans.push({
                text: raw.slice(1, -1),
                bold: false,
                italic: true,
                color: emColor
            });
        } else if (raw.startsWith('“') && raw.endsWith('”')) {
            spans.push({
                text: raw,
                bold: false,
                italic: false,
                color: themeVars.quote || themeVars.accent || themeVars.text
            });
        }
        lastIdx = tokenRe.lastIndex;
    }
    if (lastIdx < text.length) {
        spans.push({
            text: text.slice(lastIdx),
            bold: false,
            italic: false,
            color: themeVars.text
        });
    }
    return spans;
}

function wrapRichParagraphLinesPt(paragraphText, maxWidthPt, fontSizePt, themeVars, measurer = null) {
    const rawLines = String(paragraphText || '').split('\n');
    const outLines = [];

    for (const rawLine of rawLines) {
        const trimmed = rawLine.trim();
        if (!trimmed) {
            outLines.push([]);
            continue;
        }
        const spans = parseRichInlineSpans(trimmed, themeVars);
        let curSegments = [];
        let curX = 0;

        for (const span of spans) {
            const units = span.text.match(/[\u0021-\u007e]+|\s+|[\s\S]/g) || [];
            let pendingText = '';
            let pendingW = 0;

            const flushPending = () => {
                if (!pendingText) return;
                curSegments.push({
                    text: pendingText,
                    x: curX,
                    w: pendingW,
                    bold: span.bold,
                    italic: span.italic,
                    color: span.color
                });
                curX += pendingW;
                pendingText = '';
                pendingW = 0;
            };

            const pushCharByChar = (str) => {
                for (const ch of str) {
                    const cw = measureCharWidthPt(ch, fontSizePt, measurer);
                    if (curX + pendingW + cw > maxWidthPt && (curSegments.length > 0 || pendingText.length > 0) && !PUNCT_NO_START.has(ch)) {
                        flushPending();
                        outLines.push(curSegments);
                        curSegments = [];
                        curX = 0;
                    }
                    pendingText += ch;
                    pendingW += cw;
                }
            };

            for (const unit of units) {
                const uw = measureTextWidthPt(unit, fontSizePt, measurer);
                if (uw > maxWidthPt) {
                    pushCharByChar(unit);
                    continue;
                }
                if (curX + pendingW + uw > maxWidthPt && (curSegments.length > 0 || pendingText.length > 0)) {
                    if (unit.length === 1 && PUNCT_NO_START.has(unit)) {
                        pendingText += unit;
                        pendingW += uw;
                        flushPending();
                        outLines.push(curSegments);
                        curSegments = [];
                        curX = 0;
                        continue;
                    }
                    flushPending();
                    outLines.push(curSegments);
                    curSegments = [];
                    curX = 0;
                    if (/^\s+$/.test(unit)) continue;
                }
                pendingText += unit;
                pendingW += uw;
            }
            flushPending();
        }
        if (curSegments.length > 0) {
            outLines.push(curSegments);
        }
    }
    return outLines;
}

/**
 * Extract readable structured text lines from an HTML widget snippet without mounting any iframe.
 */
function extractWidgetStructuredLines(widgetHtml) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(widgetHtml || ''), 'text/html');
    doc.querySelectorAll(
        'script, style, noscript, svg, template, dialog, button, input, select, textarea, ' +
        '[hidden], [aria-hidden="true"], [role="button"], [role="dialog"], ' +
        '[class*="modal"], [class*="popup"], [class*="dialog"], [class*="toolbar"], ' +
        '[class*="config"], [class*="setting"], [class*="btn"]'
    ).forEach(el => el.remove());

    doc.querySelectorAll('[style]').forEach(el => {
        const st = (el.getAttribute('style') || '').toLowerCase();
        if (/display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\s*;|$)/.test(st)) {
            el.remove();
        }
    });

    const blockTags = new Set(['DIV', 'P', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'HEADER', 'FOOTER', 'ARTICLE', 'SUMMARY', 'DT', 'DD', 'BR', 'HR']);
    const lines = [];
    let currentLine = '';

    const walk = (node) => {
        if (!node) return;
        if (node.nodeType === Node.TEXT_NODE) {
            const txt = (node.nodeValue || '').replace(/\s+/g, ' ');
            if (txt) currentLine += txt;
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const tag = node.tagName.toUpperCase();
        if (tag === 'BR' || tag === 'HR') {
            if (currentLine.trim()) lines.push(currentLine.trim());
            currentLine = '';
            return;
        }
        const isBlock = blockTags.has(tag);
        if (isBlock && currentLine.trim()) {
            lines.push(currentLine.trim());
            currentLine = '';
        }
        for (const child of node.childNodes) {
            walk(child);
            if (tag === 'TR' && child.nodeType === Node.ELEMENT_NODE) {
                currentLine += '  ';
            }
        }
        if (isBlock && currentLine.trim()) {
            lines.push(currentLine.trim());
            currentLine = '';
        }
    };

    walk(doc.body);
    if (currentLine.trim()) lines.push(currentLine.trim());
    return lines.filter(Boolean);
}

/**
 * Rasterize a small circular avatar image (48x48 px JPEG, ~2KB) over theme background color.
 * Cached per unique avatar URL so it is stored at most ONCE in the entire PDF file!
 */
async function buildCircularAvatarJpeg(dataUrl, bgHex) {
    if (!dataUrl) return null;
    return new Promise(resolve => {
        const img = new Image();
        img.onload = () => {
            try {
                const size = 48;
                const c = document.createElement('canvas');
                c.width = size;
                c.height = size;
                const ctx = c.getContext('2d');
                ctx.fillStyle = bgHex;
                ctx.fillRect(0, 0, size, size);
                ctx.save();
                ctx.beginPath();
                ctx.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2);
                ctx.closePath();
                ctx.clip();
                ctx.drawImage(img, 0, 0, size, size);
                ctx.restore();
                const jpegUrl = c.toDataURL('image/jpeg', 0.85);
                resolve({
                    width: size,
                    height: size,
                    bytes: dataUrlToUint8Array(jpegUrl)
                });
            } catch {
                resolve(null);
            }
        };
        img.onerror = () => resolve(null);
        img.src = dataUrl;
    });
}

/**
 * Vector PDF Drawing Helpers (converting top-down Y coordinates to bottom-up PDF coordinates).
 */
class VectorPageStream {
    constructor(widthPt, heightPt) {
        this.w = widthPt;
        this.h = heightPt;
        this.ops = [];
        this.links = [];
        this.anchors = [];
        this.usedChars = {
            F1: new Set(),
            F2: new Set()
        };
    }

    py(topY) {
        return (this.h - topY).toFixed(2);
    }

    addAnchor(id, topY) {
        if (id) {
            this.anchors.push({ id, yPt: topY });
        }
    }

    addLink(targetId, x, topY, w, h) {
        if (targetId && w > 0 && h > 0) {
            this.links.push({ targetId, x, y: topY, w, h });
        }
    }

    fillRect(x, topY, w, h, colorCss) {
        const rgb = cssColorToPdfRgb(colorCss);
        const pdfY = (this.h - (topY + h)).toFixed(2);
        this.ops.push(`${rgb} rg ${x.toFixed(2)} ${pdfY} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
    }

    strokeRect(x, topY, w, h, colorCss, lineWidth = 0.8) {
        const rgb = cssColorToPdfRgb(colorCss);
        const pdfY = (this.h - (topY + h)).toFixed(2);
        this.ops.push(`q ${lineWidth.toFixed(2)} w ${rgb} RG ${x.toFixed(2)} ${pdfY} ${w.toFixed(2)} ${h.toFixed(2)} re S Q`);
    }

    drawLine(x1, topY1, x2, topY2, colorCss, lineWidth = 0.8, dashed = false) {
        const rgb = cssColorToPdfRgb(colorCss);
        const dashOp = dashed ? '[2.5 2.5] 0 d ' : '';
        this.ops.push(
            `q ${lineWidth.toFixed(2)} w ${dashOp}${rgb} RG ` +
            `${x1.toFixed(2)} ${this.py(topY1)} m ${x2.toFixed(2)} ${this.py(topY2)} l S Q`
        );
    }

    /**
     * Draw text at (x, baselineTopY) using:
     * - fontTag: 'F1' (Body font) or 'F2' (UI Sans font)
     * - bold: true to render crisp synthetic bold
     * - italic: true to apply 0.18 horizontal skew matrix
     */
    drawText(text, x, baselineTopY, fontSizePt, fontTag, colorCss, { bold = false, italic = false } = {}) {
        const s = String(text || '');
        if (!s) return;
        const set = this.usedChars[fontTag] || this.usedChars.F1;
        for (const ch of s) {
            set.add(ch);
        }
        const rgb = cssColorToPdfRgb(colorCss);
        const pdfY = (this.h - baselineTopY).toFixed(2);
        const skew = italic ? '0.18' : '0';

        this.ops.push({
            kind: 'text',
            text: s,
            fontTag,
            fontSizePt,
            x,
            pdfY,
            rgb,
            skew,
            bold
        });
    }

    drawImageXObject(xObjName, x, topY, w, h) {
        const pdfY = (this.h - (topY + h)).toFixed(2);
        this.ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${pdfY} cm /${xObjName} Do Q`);
    }

    toContentString(fontEncoders = null) {
        return this.ops.map(op => {
            if (typeof op === 'string') return op;
            const enc = fontEncoders?.[op.fontTag];
            const hex = enc ? enc(op.text) : toUtf16BeHex(op.text);
            if (op.bold) {
                const strokeW = (op.fontSizePt * 0.028).toFixed(2);
                return (
                    `q ${op.rgb} rg ${op.rgb} RG ${strokeW} w 2 Tr ` +
                    `BT /${op.fontTag} ${op.fontSizePt.toFixed(2)} Tf 1 0 ${op.skew} 1 ${op.x.toFixed(2)} ${op.pdfY} Tm ${hex} Tj ET Q`
                );
            }
            return (
                `BT ${op.rgb} rg /${op.fontTag} ${op.fontSizePt.toFixed(2)} Tf 1 0 ${op.skew} 1 ${op.x.toFixed(2)} ${op.pdfY} Tm ${hex} Tj ET`
            );
        }).join('\n');
    }
}

/**
 * Draw subtle fade turn divider using vector segments.
 */
function drawVectorTurnDivider(page, topY, mode, labelText, themeVars, uiMeasurer = null) {
    if (mode === 'none') return;
    const midY = topY + 7;
    const leftX = PAD_X;
    const rightX = PAGE_W - PAD_X;

    if (mode === 'line' || !labelText) {
        page.drawLine(leftX + 12, midY, rightX - 12, midY, themeVars.border, 0.75, false);
        return;
    }

    const fontSize = 10.5;
    const textW = measureTextWidthPt(labelText, fontSize, uiMeasurer);
    const centerX = PAGE_W / 2;
    const gap = 12;
    const lineLeftEnd = Math.max(leftX, centerX - textW / 2 - gap);
    const lineRightStart = Math.min(rightX, centerX + textW / 2 + gap);

    if (lineLeftEnd > leftX + 6) {
        page.drawLine(leftX + 6, midY, lineLeftEnd, midY, themeVars.border, 0.75, false);
    }
    if (rightX - 6 > lineRightStart) {
        page.drawLine(lineRightStart, midY, rightX - 6, midY, themeVars.border, 0.75, false);
    }

    page.drawText(labelText, centerX - textW / 2, midY + 3.5, fontSize, 'F2', themeVars.muted);
}

/**
 * Draw document title & metadata header on page 1.
 */
function drawVectorDocHeader(page, topY, titleText, metaText, bodyFontTag, themeVars, bodyMeasurer = null, uiMeasurer = null) {
    const cleanTitle = truncateSingleLinePt(titleText, CONTENT_W, 21, bodyMeasurer);
    const cleanMeta = truncateSingleLinePt(metaText, CONTENT_W, 11, uiMeasurer);
    page.drawText(cleanTitle, PAD_X, topY + 20, 21, bodyFontTag, themeVars.text);
    page.drawText(cleanMeta, PAD_X, topY + 42, 11, 'F2', themeVars.muted);
    page.drawLine(PAD_X, topY + 54, PAGE_W - PAD_X, topY + 54, themeVars.accent || themeVars.text, 0.9, false);
    return 72;
}

/**
 * Draw page footer ("↑ 目录" on left if showBackToToc, page number on right).
 */
function drawVectorPageFooter(page, pageNum, showBackToToc, themeVars, uiMeasurer = null) {
    const baselineY = page.h - PAD_BOTTOM + 4;
    if (showBackToToc) {
        const backLabel = '↑ 目录';
        const bw = measureTextWidthPt(backLabel, 10.5, uiMeasurer);
        page.drawText(backLabel, PAD_X, baselineY, 10.5, 'F2', themeVars.muted);
        page.addLink('pdf-toc', PAD_X - 4, baselineY - 12, bw + 10, 18);
    }
    const numStr = String(pageNum);
    const nw = measureTextWidthPt(numStr, 10.5, uiMeasurer);
    page.drawText(numStr, PAGE_W - PAD_X - nw, baselineY, 10.5, 'F2', themeVars.muted);
}

async function preparePdfFontResource(fontTag, uniqueCharsSet, fontSpec) {
    const chars = Array.from(uniqueCharsSet);
    const { measurer, parsedTtf, cssFontFamily, fontMode } = fontSpec;
    let subset = null;

    if (parsedTtf && chars.length > 0) {
        subset = buildParsedTrueTypeSubset(chars, parsedTtf);
    }
    if (!subset && chars.length > 0 && measurer?.hasCanvas) {
        subset = buildTracedTrueTypeSubset(chars, cssFontFamily, measurer);
    }

    if (subset && subset.ttfBytes && subset.ttfBytes.byteLength > 0) {
        const gidMap = new Map();
        const gidToChar = [''];
        for (let i = 0; i < chars.length; i++) {
            gidMap.set(chars[i], i + 1);
            gidToChar.push(chars[i]);
        }
        const compTtf = await deflateBytes(subset.ttfBytes);
        const toUniStr = buildToUnicodeCMap(gidToChar);
        const compToUni = await deflateBytes(asciiBytes(toUniStr));
        const psName = `PCE_${fontTag}_Subset`;
        return {
            embedded: true,
            psName,
            flags: 4,
            wStr: buildPdfWidthArray(subset.advances),
            ttfComp: compTtf,
            ttfRawLen: subset.ttfBytes.byteLength,
            toUniComp: compToUni,
            encode: (text) => {
                let hex = '<';
                for (const ch of String(text || '')) {
                    const gid = gidMap.get(ch) || 0;
                    hex += gid.toString(16).padStart(4, '0').toUpperCase();
                }
                return hex + '>';
            }
        };
    }

    // Fallback when running headless without Canvas/TTF (e.g. Node tests):
    // Emit standard CJK PostScript font + accurate ASCII /W widths matching fallbackCharWidthEm!
    const meta = resolveFallbackCidFontMeta(fontMode, cssFontFamily);
    const asciiWidths = [];
    for (let code = 0x20; code <= 0x7e; code++) {
        const ch = String.fromCharCode(code);
        asciiWidths.push(Math.round(fallbackCharWidthEm(ch) * 1000));
    }
    return {
        embedded: false,
        psName: meta.psName,
        flags: meta.flags,
        wStr: `[ 1 [ ${asciiWidths.join(' ')} ] ]`,
        encode: toUtf16BeHex
    };
}

/**
 * Assemble the final pure vector PDF 1.4 binary with:
 * - Embedded TrueType subset fonts (F1 body font, F2 UI font) with /ToUnicode and exact /W widths
 * - Shared tiny avatar XObjects (each unique avatar stored once)
 * - Clickable internal /Subtype /Link annotations
 */
async function buildVectorPdfBinary(vectorPages, sharedAvatars, fontSpecs) {
    const usedF1 = new Set();
    const usedF2 = new Set();
    for (const vp of vectorPages) {
        for (const ch of vp.usedChars.F1) usedF1.add(ch);
        for (const ch of vp.usedChars.F2) usedF2.add(ch);
    }

    const f1Res = await preparePdfFontResource('F1', usedF1, fontSpecs.F1);
    const f2Res = await preparePdfFontResource('F2', usedF2, fontSpecs.F2);
    const fontEncoders = {
        F1: f1Res.encode,
        F2: f2Res.encode
    };

    // Object ID allocation:
    // 1: Catalog
    // 2: Pages
    let nextId = 3;
    const allocFontIds = (res) => {
        if (res.embedded) {
            return {
                type0Id: nextId++,
                cidId: nextId++,
                fdId: nextId++,
                ffId: nextId++,
                toUniId: nextId++
            };
        }
        return {
            type0Id: nextId++,
            cidId: nextId++,
            fdId: nextId++
        };
    };
    const f1Ids = allocFontIds(f1Res);
    const f2Ids = allocFontIds(f2Res);

    // Shared avatar image XObjects
    const avatarObjMap = new Map();
    for (const [key, av] of sharedAvatars.entries()) {
        if (av && av.bytes && av.bytes.byteLength > 0) {
            avatarObjMap.set(key, {
                objId: nextId++,
                ...av
            });
        }
    }

    // First pass: collect all anchors across all pages
    const anchorTargetMap = new Map();
    vectorPages.forEach((vp, pIdx) => {
        for (const a of vp.anchors) {
            if (!anchorTargetMap.has(a.id)) {
                anchorTargetMap.set(a.id, { pageIndex: pIdx, yPt: a.yPt });
            }
        }
    });

    const pageRecords = vectorPages.map(vp => {
        const pageObjId = nextId++;
        const contentObjId = nextId++;
        const validLinks = vp.links.filter(l => anchorTargetMap.has(l.targetId));
        const annotIds = validLinks.map(() => nextId++);
        return {
            vp,
            pageObjId,
            contentObjId,
            validLinks,
            annotIds
        };
    });

    const totalObjects = nextId - 1;
    const offsets = new Array(totalObjects + 1).fill(0);
    const chunks = [];
    let byteCursor = 0;

    const pushBytes = (u8) => {
        chunks.push(u8);
        byteCursor += u8.byteLength;
    };
    const pushStr = (s) => {
        pushBytes(asciiBytes(s));
    };
    const beginObj = (id) => {
        offsets[id] = byteCursor;
        pushStr(`${id} 0 obj\n`);
    };
    const endObj = () => {
        pushStr('\nendobj\n');
    };

    const writeFontObjects = (res, ids) => {
        if (res.embedded) {
            beginObj(ids.type0Id);
            pushStr(
                `<< /Type /Font /Subtype /Type0 /BaseFont /${res.psName} /Encoding /Identity-H ` +
                `/DescendantFonts [ ${ids.cidId} 0 R ] /ToUnicode ${ids.toUniId} 0 R >>`
            );
            endObj();

            beginObj(ids.cidId);
            pushStr(
                `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${res.psName} ` +
                `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
                `/FontDescriptor ${ids.fdId} 0 R /DW 1000 /W ${res.wStr} /CIDToGIDMap /Identity >>`
            );
            endObj();

            beginObj(ids.fdId);
            pushStr(
                `<< /Type /FontDescriptor /FontName /${res.psName} /Flags ${res.flags} ` +
                `/FontBBox [ -250 -200 1000 880 ] /ItalicAngle 0 /Ascent 850 /Descent -150 ` +
                `/CapHeight 700 /StemV 80 /FontFile2 ${ids.ffId} 0 R >>`
            );
            endObj();

            beginObj(ids.ffId);
            const ffFilter = res.ttfComp.compressed ? ' /Filter /FlateDecode' : '';
            pushStr(`<< /Length ${res.ttfComp.bytes.byteLength} /Length1 ${res.ttfRawLen}${ffFilter} >>\nstream\n`);
            pushBytes(res.ttfComp.bytes);
            pushStr('\nendstream');
            endObj();

            beginObj(ids.toUniId);
            const tuFilter = res.toUniComp.compressed ? ' /Filter /FlateDecode' : '';
            pushStr(`<< /Length ${res.toUniComp.bytes.byteLength}${tuFilter} >>\nstream\n`);
            pushBytes(res.toUniComp.bytes);
            pushStr('\nendstream');
            endObj();
        } else {
            beginObj(ids.type0Id);
            pushStr(
                `<< /Type /Font /Subtype /Type0 /BaseFont /${res.psName} /Encoding /UniGB-UTF16-H ` +
                `/DescendantFonts [ ${ids.cidId} 0 R ] >>`
            );
            endObj();

            beginObj(ids.cidId);
            pushStr(
                `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${res.psName} ` +
                `/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> ` +
                `/FontDescriptor ${ids.fdId} 0 R /DW 1000 /W ${res.wStr} >>`
            );
            endObj();

            beginObj(ids.fdId);
            pushStr(
                `<< /Type /FontDescriptor /FontName /${res.psName} /Flags ${res.flags} ` +
                `/FontBBox [ -250 -143 1000 859 ] /ItalicAngle 0 /Ascent 859 /Descent -143 /CapHeight 700 /StemV 80 >>`
            );
            endObj();
        }
    };

    // PDF 1.4 Header
    pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    // 1: Catalog
    beginObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>');
    endObj();

    // 2: Pages
    const kidsRefs = pageRecords.map(r => `${r.pageObjId} 0 R`).join(' ');
    beginObj(2);
    pushStr(`<< /Type /Pages /Count ${pageRecords.length} /Kids [ ${kidsRefs} ] >>`);
    endObj();

    // Font objects
    writeFontObjects(f1Res, f1Ids);
    writeFontObjects(f2Res, f2Ids);

    // Shared Avatar XObjects
    const xObjectDictEntries = [];
    for (const [key, av] of avatarObjMap.entries()) {
        xObjectDictEntries.push(`/${key} ${av.objId} 0 R`);
        beginObj(av.objId);
        pushStr(
            `<< /Type /XObject /Subtype /Image /Width ${av.width} /Height ${av.height} ` +
            `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${av.bytes.byteLength} >>\nstream\n`
        );
        pushBytes(av.bytes);
        pushStr('\nendstream');
        endObj();
    }
    const xObjectResStr = xObjectDictEntries.length > 0
        ? ` /XObject << ${xObjectDictEntries.join(' ')} >>`
        : '';

    // Pages + Content Streams + Link Annotations
    for (const rec of pageRecords) {
        const { vp, pageObjId, contentObjId, validLinks, annotIds } = rec;
        const wPt = vp.w.toFixed(2);
        const hPt = vp.h.toFixed(2);
        const annotsPart = annotIds.length > 0
            ? ` /Annots [ ${annotIds.map(id => `${id} 0 R`).join(' ')} ]`
            : '';

        beginObj(pageObjId);
        pushStr(
            `<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ${wPt} ${hPt} ] ` +
            `/Resources << /Font << /F1 ${f1Ids.type0Id} 0 R /F2 ${f2Ids.type0Id} 0 R >>${xObjectResStr} >> ` +
            `/Contents ${contentObjId} 0 R${annotsPart} >>`
        );
        endObj();

        const contentBytes = asciiBytes(vp.toContentString(fontEncoders));
        beginObj(contentObjId);
        pushStr(`<< /Length ${contentBytes.byteLength} >>\nstream\n`);
        pushBytes(contentBytes);
        pushStr('\nendstream');
        endObj();

        for (let k = 0; k < validLinks.length; k++) {
            const link = validLinks[k];
            const annotId = annotIds[k];
            const target = anchorTargetMap.get(link.targetId);
            const targetPageRec = pageRecords[target.pageIndex];
            const destTopPt = Math.max(0, targetPageRec.vp.h - Math.max(0, target.yPt - 10)).toFixed(2);

            const x1 = Math.max(0, link.x).toFixed(2);
            const y2 = Math.max(0, vp.h - link.y).toFixed(2);
            const x2 = Math.max(0, link.x + link.w).toFixed(2);
            const y1 = Math.max(0, vp.h - (link.y + link.h)).toFixed(2);

            beginObj(annotId);
            pushStr(
                `<< /Type /Annot /Subtype /Link /Rect [ ${x1} ${y1} ${x2} ${y2} ] ` +
                `/Border [ 0 0 0 ] /Dest [ ${targetPageRec.pageObjId} 0 R /XYZ 0 ${destTopPt} null ] >>`
            );
            endObj();
        }
    }

    // Xref table
    const xrefOffset = byteCursor;
    pushStr(`xref\n0 ${totalObjects + 1}\n`);
    pushStr('0000000000 65535 f \n');
    for (let id = 1; id <= totalObjects; id++) {
        const offStr = String(offsets[id]).padStart(10, '0');
        pushStr(`${offStr} 00000 n \n`);
    }
    pushStr(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

    return chunks;
}

/**
 * Flatten a turn into fine-grained line-level FlowAtoms so long messages paginate smoothly line-by-line
 * across 9:16 mobile pages (with User message background drawn seamlessly on each page segment).
 */
function buildTurnFlowAtoms(turn, dividerMode, bodyFontTag, themeVars, bodyMeasurer = null, uiMeasurer = null) {
    const atoms = [];

    if (dividerMode !== 'none') {
        atoms.push({
            kind: 'turn-divider',
            height: 28,
            keepWithNext: true,
            layerNum: turn.layerNum,
            dividerMode,
            dividerText: turn.dividerText
        });
    }

    turn.messages.forEach((msg, mIdx) => {
        const isUser = msg.isUser;
        const padX = isUser ? 14 : 0;
        const innerW = CONTENT_W - padX * 2;
        const msgAnchorLayer = (dividerMode === 'none' && mIdx === 0) ? turn.layerNum : null;

        if (isUser) {
            atoms.push({
                kind: 'spacer',
                height: 10,
                isUserBg: true,
                keepWithNext: true,
                layerNum: msgAnchorLayer
            });
        }

        // 1. Role header atom
        const roleH = msg.avatarKey ? 26 : 20;
        atoms.push({
            kind: 'role-header',
            height: roleH,
            isUserBg: isUser,
            padX,
            keepWithNext: true,
            layerNum: isUser ? null : msgAnchorLayer,
            sender: msg.sender,
            avatarKey: msg.avatarKey,
            roleRefs: msg.roleRefs
        });

        // 2. Mode B inline collapsed blocks (line-by-line so long thinking blocks also paginate cleanly!)
        if (msg.inlineFolds && msg.inlineFolds.length > 0) {
            const foldAvailW = innerW - 12;
            for (const fold of msg.inlineFolds) {
                const titleText = truncateSingleLinePt(decodeHtmlEntities(fold.title), foldAvailW, 10.5, uiMeasurer);
                atoms.push({
                    kind: 'fold-line',
                    height: 16,
                    isUserBg: isUser,
                    padX,
                    isTitle: true,
                    keepWithNext: true,
                    text: titleText
                });
                const lines = wrapPlainLinesPt(decodeHtmlEntities(fold.content), foldAvailW, 11.5, uiMeasurer);
                lines.forEach((ln) => {
                    atoms.push({
                        kind: 'fold-line',
                        height: 17.5,
                        isUserBg: isUser,
                        padX,
                        isTitle: false,
                        text: ln
                    });
                });
                atoms.push({
                    kind: 'spacer',
                    height: 6,
                    isUserBg: isUser
                });
            }
        }

        // 3. Body paragraphs & widgets (line-by-line)
        msg.bodyBlocks.forEach((blk, bIdx) => {
            if (blk.type === 'paragraph') {
                const lines = wrapRichParagraphLinesPt(blk.text, innerW, 15, themeVars, bodyMeasurer);
                lines.forEach(segments => {
                    atoms.push({
                        kind: 'body-line',
                        height: 26,
                        isUserBg: isUser,
                        padX,
                        fontTag: bodyFontTag,
                        segments
                    });
                });
                if (bIdx < msg.bodyBlocks.length - 1) {
                    atoms.push({
                        kind: 'spacer',
                        height: 10,
                        isUserBg: isUser
                    });
                }
            } else if (blk.type === 'widget') {
                const wAvailW = innerW - 20;
                const wLines = [];
                for (const raw of blk.lines) {
                    wLines.push(...wrapPlainLinesPt(raw, wAvailW, 11.5, uiMeasurer));
                }
                if (wLines.length > 0) {
                    atoms.push({
                        kind: 'spacer',
                        height: 4,
                        isUserBg: isUser
                    });
                    wLines.forEach((ln, lIdx) => {
                        atoms.push({
                            kind: 'widget-line',
                            height: 18,
                            isUserBg: isUser,
                            padX,
                            isFirst: lIdx === 0,
                            isLast: lIdx === wLines.length - 1,
                            text: ln
                        });
                    });
                    atoms.push({
                        kind: 'spacer',
                        height: 6,
                        isUserBg: isUser
                    });
                }
            }
        });

        if (isUser) {
            atoms.push({
                kind: 'spacer',
                height: 10,
                isUserBg: true
            });
        }

        // Gap after message
        if (mIdx < turn.messages.length - 1) {
            atoms.push({
                kind: 'spacer',
                height: 16,
                isUserBg: false
            });
        }
    });

    return atoms;
}

/**
 * Render a list of FlowAtoms onto a VectorPageStream starting at startY.
 * Contiguous atoms with `isUserBg: true` are automatically grouped into a single smooth background box,
 * and contiguous `widget-line` atoms are framed in a clean widget border box.
 */
function renderAtomsOnVectorPage(page, atoms, startY, themeVars, uiMeasurer = null) {
    // Pass 1: compute Y positions for each atom
    const positioned = [];
    let curY = startY;
    for (const atom of atoms) {
        positioned.push({ atom, topY: curY, bottomY: curY + atom.height });
        curY += atom.height;
    }

    // Pass 2: draw contiguous User message background rectangles
    let uStart = null;
    let uEnd = null;
    const flushUserBg = () => {
        if (uStart !== null && uEnd !== null && uEnd > uStart) {
            page.fillRect(PAD_X, uStart, CONTENT_W, uEnd - uStart, themeVars.userBg);
        }
        uStart = null;
        uEnd = null;
    };
    for (const p of positioned) {
        if (p.atom.isUserBg) {
            if (uStart === null) uStart = p.topY;
            uEnd = p.bottomY;
        } else {
            flushUserBg();
        }
    }
    flushUserBg();

    // Pass 3: draw contiguous Widget border rectangles
    let wStart = null;
    let wEnd = null;
    let wPadX = 0;
    const flushWidgetBox = () => {
        if (wStart !== null && wEnd !== null && wEnd > wStart) {
            const wx = PAD_X + wPadX;
            const ww = CONTENT_W - wPadX * 2;
            page.strokeRect(wx, wStart - 3, ww, (wEnd - wStart) + 6, themeVars.border, 0.75);
        }
        wStart = null;
        wEnd = null;
    };
    for (const p of positioned) {
        if (p.atom.kind === 'widget-line') {
            if (wStart === null) {
                wStart = p.topY;
                wPadX = p.atom.padX || 0;
            }
            wEnd = p.bottomY;
        } else {
            flushWidgetBox();
        }
    }
    flushWidgetBox();

    // Pass 4: draw individual atom foreground content & anchors
    for (const { atom, topY } of positioned) {
        if (atom.layerNum !== null && atom.layerNum !== undefined) {
            page.addAnchor(`pdf-layer-${atom.layerNum}`, topY);
        }
        if (atom.anchorId) {
            page.addAnchor(atom.anchorId, topY);
        }

        const leftX = PAD_X + (atom.padX || 0);
        const innerW = CONTENT_W - (atom.padX || 0) * 2;

        if (atom.kind === 'turn-divider') {
            drawVectorTurnDivider(page, topY + 4, atom.dividerMode, atom.dividerText, themeVars, uiMeasurer);
        } else if (atom.kind === 'role-header') {
            let nameX = leftX;
            if (atom.avatarKey) {
                page.drawImageXObject(atom.avatarKey, leftX, topY, 20, 20);
                nameX += 26;
            }
            const baselineY = topY + (atom.avatarKey ? 14 : 13);
            page.drawText(atom.sender, nameX, baselineY, 11.5, 'F2', themeVars.muted, { bold: true });

            if (atom.roleRefs && atom.roleRefs.length > 0) {
                let rx = leftX + innerW;
                for (let i = atom.roleRefs.length - 1; i >= 0; i--) {
                    const ref = atom.roleRefs[i];
                    const rw = measureTextWidthPt(ref.label, 10, uiMeasurer);
                    rx -= rw;
                    page.drawText(ref.label, rx, baselineY, 10, 'F2', themeVars.muted);
                    page.drawLine(rx, baselineY + 2.5, rx + rw, baselineY + 2.5, themeVars.border, 0.6, true);
                    page.addLink(ref.targetId, rx - 3, baselineY - 11, rw + 6, 16);
                    rx -= 8;
                }
            }
        } else if (atom.kind === 'fold-line') {
            page.drawLine(leftX + 1, topY, leftX + 1, topY + atom.height, themeVars.border, 1.2, false);
            if (atom.isTitle) {
                page.drawText(atom.text, leftX + 10, topY + 11.5, 10, 'F2', themeVars.muted);
            } else {
                page.drawText(atom.text, leftX + 10, topY + 13, 11.5, 'F2', themeVars.muted);
            }
        } else if (atom.kind === 'body-line') {
            const baselineY = topY + 18.5;
            for (const seg of atom.segments) {
                page.drawText(
                    seg.text,
                    leftX + seg.x,
                    baselineY,
                    15,
                    atom.fontTag,
                    seg.color,
                    { bold: seg.bold, italic: seg.italic }
                );
            }
        } else if (atom.kind === 'widget-line') {
            page.drawText(atom.text, leftX + 10, topY + 13, 11.5, 'F2', themeVars.muted);
        } else if (atom.kind === 'appendix-head') {
            const backLabel = '↩ 返回正文';
            const bw = measureTextWidthPt(backLabel, 10, uiMeasurer);
            const maxTitleW = CONTENT_W - bw - 14;
            const cleanTitle = truncateSingleLinePt(atom.titleText, maxTitleW, 11.5, uiMeasurer);
            page.drawText(cleanTitle, PAD_X, topY + 14, 11.5, 'F2', themeVars.text, { bold: true });

            const bx = PAGE_W - PAD_X - bw;
            page.drawText(backLabel, bx, topY + 14, 10, 'F2', themeVars.muted);
            page.addLink(atom.backAnchorId, bx - 4, topY + 2, bw + 8, 16);
        }
    }
}

export async function exportAsPdf() {
    const ctx = SillyTavern.getContext();
    const { chat, name1, name2 } = ctx;
    if (!chat || chat.length === 0) {
        toastr.warning('当前没有可导出的聊天记录');
        return;
    }
    const scanState = scanChatState();
    const { selectedLayers } = getExportLayers(scanState);
    if (selectedLayers.length === 0) {
        toastr.warning('所选层数范围内没有可导出的消息');
        return;
    }

    const showToc = settings.pdfShowToc !== false;
    const showAvatar = settings.pdfShowAvatar === true;
    const dividerMode = ['layer', 'number', 'line', 'none'].includes(settings.pdfLayerDividerMode)
        ? settings.pdfLayerDividerMode
        : 'layer';
    const pageStructure = settings.pdfPageStructure === 'continuous' ? 'continuous' : 'paged';
    const collapseMode = ['hide', 'inline', 'appendix'].includes(settings.pdfCollapseMode)
        ? settings.pdfCollapseMode
        : 'inline';
    const defaultTheme = normalizeHtmlThemeId(settings.pdfDefaultTheme || 'sepia');
    const tavernThemeSnapshot = detectTavernThemeColors();
    const resolvedThemes = HTML_THEME_PRESETS.map(preset => ({
        id: preset.id,
        shortLabel: preset.shortLabel,
        vars: preset.id === 'tavern' ? tavernThemeSnapshot.vars : preset.vars
    }));
    const themeObj = resolvedThemes.find(t => t.id === defaultTheme) || resolvedThemes.find(t => t.id === 'sepia') || resolvedThemes[1];
    const themeVars = themeObj.vars;

    const pdfFontCfg = await buildPdfFontConfigAsync();
    const parsedTtf = pdfFontCfg.customFontBytes ? parseTrueTypeFont(pdfFontCfg.customFontBytes) : null;
    const bodyMeasurer = createFontMeasurer(pdfFontCfg.bodyFontFamily, parsedTtf);
    const uiMeasurer = createFontMeasurer(pdfFontCfg.uiFontFamily, null);
    const bodyFontTag = 'F1';
    const fontSpecs = {
        F1: {
            measurer: bodyMeasurer,
            parsedTtf,
            cssFontFamily: pdfFontCfg.bodyFontFamily,
            fontMode: pdfFontCfg.fontMode
        },
        F2: {
            measurer: uiMeasurer,
            parsedTtf: null,
            cssFontFamily: pdfFontCfg.uiFontFamily,
            fontMode: 'sans'
        }
    };

    const dateStr = new Date().toISOString().slice(0, 10);
    const avatarDataUrlCache = new Map();
    const avatarUrlToKey = new Map();
    const sharedAvatars = new Map();
    let avatarKeySeq = 0;

    let exportedMsgCount = 0;
    let appendixSeq = 0;
    const appendixNotes = [];
    const preparedTurns = [];

    for (const layer of selectedLayers) {
        const turnLabel = layer.isOpening ? '开场白' : `第 ${layer.layerNum} 层`;
        const turnMessages = [];
        const previewSnippets = [];

        for (const m of layer.messages) {
            const isUser = Boolean(m.is_user);
            const sender = String(m.name || (isUser ? name1 : name2));
            const { cleanText, collapsedBlocks, widgets } = parseMessage(m.mes, false, scanState);

            const rawBlocks = cleanText.split(/\n{2,}/);
            const bodyBlocks = [];
            for (const rb of rawBlocks) {
                const trimmed = rb.trim();
                if (!trimmed) continue;
                const wMatch = trimmed.match(/^__PCE_WIDGET_(\d+)__$/);
                if (wMatch) {
                    const widgetHtml = widgets[Number(wMatch[1])] || '';
                    const wLines = extractWidgetStructuredLines(widgetHtml);
                    if (wLines.length > 0) {
                        bodyBlocks.push({ type: 'widget', lines: wLines });
                    }
                } else {
                    bodyBlocks.push({ type: 'paragraph', text: trimmed });
                }
            }

            const hasCollapsed = collapsedBlocks.length > 0 && collapseMode !== 'hide';
            if (!hasCollapsed && bodyBlocks.length === 0) continue;
            exportedMsgCount += 1;

            const plainSnippet = cleanText
                .replace(/__PCE_WIDGET_\d+__/g, '[美化卡]')
                .replace(/\*\*([\s\S]+?)\*\*/g, '$1')
                .replace(/\*([^\*\n]+?)\*/g, '$1')
                .replace(/\s+/g, ' ')
                .trim();
            if (plainSnippet) {
                previewSnippets.push(plainSnippet);
            }

            let avatarKey = null;
            if (showAvatar) {
                const avatarUrl = resolveAvatarUrlForMessage(m, ctx);
                if (avatarUrl) {
                    const cacheKey = `${avatarUrl}__${isUser ? 'u' : 'c'}`;
                    if (avatarUrlToKey.has(cacheKey)) {
                        avatarKey = avatarUrlToKey.get(cacheKey);
                    } else {
                        const dataUrl = await fetchAvatarDataUrl(avatarUrl, avatarDataUrlCache);
                        const avObj = await buildCircularAvatarJpeg(dataUrl, isUser ? themeVars.userBg : themeVars.bg);
                        if (avObj) {
                            avatarKeySeq += 1;
                            avatarKey = `Av${avatarKeySeq}`;
                            sharedAvatars.set(avatarKey, avObj);
                        }
                        avatarUrlToKey.set(cacheKey, avatarKey);
                    }
                }
            }

            let inlineFolds = [];
            let roleRefs = [];
            if (collapsedBlocks.length > 0) {
                if (collapseMode === 'inline') {
                    inlineFolds = collapsedBlocks;
                } else if (collapseMode === 'appendix') {
                    roleRefs = collapsedBlocks.map(b => {
                        appendixSeq += 1;
                        const noteId = `pdf-note-${appendixSeq}`;
                        const backAnchorId = `pdf-layer-${layer.layerNum}`;
                        const shortTitle = decodeHtmlEntities(b.title || '折叠')
                            .replace(/^(?:折叠|正则折叠|正则剥离)[：:\s]*/i, '')
                            .trim() || '折叠';
                        appendixNotes.push({
                            seq: appendixSeq,
                            noteId,
                            backAnchorId,
                            layerLabel: turnLabel,
                            title: b.title,
                            content: b.content
                        });
                        return {
                            targetId: noteId,
                            label: `折叠: ${shortTitle} [${appendixSeq}]`
                        };
                    });
                }
            }

            turnMessages.push({
                isUser,
                sender,
                avatarKey,
                inlineFolds,
                roleRefs,
                bodyBlocks
            });
        }

        if (turnMessages.length > 0) {
            let dividerText = '';
            if (dividerMode === 'layer') {
                dividerText = turnLabel;
            } else if (dividerMode === 'number') {
                dividerText = String(layer.layerNum).padStart(2, '0');
            }
            const joinedPreview = previewSnippets.join(' ').trim();
            const turnPreview = joinedPreview
                ? truncateSingleLinePt(joinedPreview, CONTENT_W - 8, 11.5, bodyMeasurer)
                : '…';

            preparedTurns.push({
                layerNum: layer.layerNum,
                isOpening: layer.isOpening,
                label: turnLabel,
                dividerText,
                preview: turnPreview,
                messages: turnMessages
            });
        }
    }

    if (preparedTurns.length === 0) {
        toastr.warning('过滤后没有可导出的内容');
        return;
    }

    try {
        const rangeText = buildRangeLabel(selectedLayers);
        const metaText = `存档日期：${dateStr} · ${rangeText} · 共 ${exportedMsgCount} 条记录`;

        // Build TOC range buckets
        const tocBuckets = [];
        const openingTurn = preparedTurns.find(t => t.isOpening);
        if (openingTurn) {
            tocBuckets.push({
                targetId: `pdf-layer-${openingTurn.layerNum}`,
                label: '开场白'
            });
        }
        const roundTurns = preparedTurns.filter(t => !t.isOpening);
        const bucketMap = new Map();
        roundTurns.forEach(t => {
            const bIdx = Math.floor((t.layerNum - 1) / 10);
            if (!bucketMap.has(bIdx)) bucketMap.set(bIdx, []);
            bucketMap.get(bIdx).push(t);
        });
        bucketMap.forEach(group => {
            const first = group[0].layerNum;
            const last = group[group.length - 1].layerNum;
            const label = first === last ? `第 ${first} 层` : `第 ${first} – ${last} 层`;
            tocBuckets.push({ targetId: `pdf-layer-${first}`, label });
        });
        if (appendixNotes.length > 0) {
            tocBuckets.push({ targetId: 'pdf-appendix-top', label: '折叠尾注' });
        }

        // Build Appendix flow atoms
        const appendixAtoms = [];
        if (appendixNotes.length > 0) {
            appendixAtoms.push({
                kind: 'turn-divider',
                height: 28,
                keepWithNext: true,
                anchorId: 'pdf-appendix-top',
                dividerMode: 'layer',
                dividerText: '折叠内容尾注'
            });
            appendixNotes.forEach((n, nIdx) => {
                const titleText = `[${n.seq}] ${n.layerLabel} · ${decodeHtmlEntities(n.title)}`;
                appendixAtoms.push({
                    kind: 'appendix-head',
                    height: 20,
                    keepWithNext: true,
                    anchorId: n.noteId,
                    titleText,
                    backAnchorId: n.backAnchorId
                });
                const lines = wrapPlainLinesPt(decodeHtmlEntities(n.content), CONTENT_W - 12, 11.5, uiMeasurer);
                lines.forEach(ln => {
                    appendixAtoms.push({
                        kind: 'fold-line',
                        height: 17.5,
                        isUserBg: false,
                        padX: 0,
                        isTitle: false,
                        text: ln
                    });
                });
                if (nIdx < appendixNotes.length - 1) {
                    appendixAtoms.push({
                        kind: 'spacer',
                        height: 12,
                        isUserBg: false
                    });
                }
            });
        }

        const drawVectorTocPage = (page, isFirstTocPage, rows, layerPageNumMap, appendixPageNum, pageNum) => {
            let curY = PAD_TOP;
            if (isFirstTocPage) {
                page.addAnchor('pdf-toc', PAD_TOP);
                curY += drawVectorDocHeader(page, curY, name2, metaText, bodyFontTag, themeVars, bodyMeasurer, uiMeasurer);

                page.drawText('目录', PAD_X, curY + 10, 10.5, 'F2', themeVars.muted);
                curY += 20;

                let rx = PAD_X;
                for (const b of tocBuckets) {
                    const bw = measureTextWidthPt(b.label, 12, uiMeasurer);
                    if (rx + bw > PAGE_W - PAD_X && rx > PAD_X) {
                        rx = PAD_X;
                        curY += 20;
                    }
                    const color = b.targetId === 'pdf-appendix-top' ? (themeVars.accent || themeVars.text) : themeVars.text;
                    page.drawText(b.label, rx, curY + 11, 12, 'F2', color);
                    page.addLink(b.targetId, rx - 3, curY - 1, bw + 6, 18);
                    rx += bw + 14;
                }
                curY += 22;
                page.drawLine(PAD_X, curY, PAGE_W - PAD_X, curY, themeVars.border, 0.75, false);
                curY += 8;
            } else {
                page.drawText('目录（续）', PAD_X, curY + 10, 10.5, 'F2', themeVars.muted);
                curY += 22;
            }

            rows.forEach((row, rIdx) => {
                const rowTop = curY;
                const isApp = row.type === 'appendix';
                const pNum = isApp ? appendixPageNum : (layerPageNumMap.get(row.layerNum) || 2);
                const pNumStr = String(pNum).padStart(2, '0');
                const targetId = isApp ? 'pdf-appendix-top' : `pdf-layer-${row.layerNum}`;

                page.drawText(row.label, PAD_X, rowTop + 16, 12.5, 'F2', isApp ? themeVars.muted : themeVars.text);
                const nw = measureTextWidthPt(pNumStr, 10.5, uiMeasurer);
                page.drawText(pNumStr, PAGE_W - PAD_X - nw, rowTop + 16, 10.5, 'F2', themeVars.muted);

                if (row.preview) {
                    page.drawText(row.preview, PAD_X, rowTop + 34, 11.5, bodyFontTag, themeVars.muted);
                }

                const rowH = row.preview ? 44 : 28;
                page.addLink(targetId, PAD_X, rowTop, CONTENT_W, rowH);
                curY += rowH;

                if (rIdx < rows.length - 1) {
                    page.drawLine(PAD_X, curY, PAGE_W - PAD_X, curY, themeVars.border, 0.6, true);
                }
            });

            drawVectorPageFooter(page, pageNum, false, themeVars, uiMeasurer);
        };

        const vectorPages = [];

        if (pageStructure === 'continuous') {
            // Dynamic height per turn (1 turn = 1 continuous page, never split)
            const allTocRows = preparedTurns.map(t => ({
                type: 'turn',
                layerNum: t.layerNum,
                label: t.label,
                preview: t.preview
            }));
            if (appendixAtoms.length > 0) {
                allTocRows.push({
                    type: 'appendix',
                    label: `附：折叠内容尾注（${appendixNotes.length} 处）`,
                    preview: ''
                });
            }

            const tocOffset = showToc ? 1 : 0;
            const layerPageNumMap = new Map();
            preparedTurns.forEach((t, idx) => {
                layerPageNumMap.set(t.layerNum, tocOffset + idx + 1);
            });
            const appendixPageNum = tocOffset + preparedTurns.length + 1;

            if (showToc) {
                const tocH = Math.max(PAGE_H, PAD_TOP + 140 + allTocRows.length * 44 + FOOTER_H + PAD_BOTTOM);
                const tocPage = new VectorPageStream(PAGE_W, tocH);
                tocPage.fillRect(0, 0, PAGE_W, tocH, themeVars.bg);
                drawVectorTocPage(tocPage, true, allTocRows, layerPageNumMap, appendixPageNum, 1);
                vectorPages.push(tocPage);
            }

            preparedTurns.forEach((turn, idx) => {
                const atoms = buildTurnFlowAtoms(turn, dividerMode, bodyFontTag, themeVars, bodyMeasurer, uiMeasurer);
                const atomsH = atoms.reduce((s, a) => s + a.height, 0);
                const includeHeader = !showToc && idx === 0;
                const headerH = includeHeader ? 72 : 0;
                const pageH = Math.max(320, PAD_TOP + headerH + atomsH + FOOTER_H + PAD_BOTTOM);
                const vp = new VectorPageStream(PAGE_W, pageH);
                vp.fillRect(0, 0, PAGE_W, pageH, themeVars.bg);

                let startY = PAD_TOP;
                if (includeHeader) {
                    startY += drawVectorDocHeader(vp, startY, name2, metaText, bodyFontTag, themeVars, bodyMeasurer, uiMeasurer);
                }
                renderAtomsOnVectorPage(vp, atoms, startY, themeVars, uiMeasurer);
                drawVectorPageFooter(vp, vectorPages.length + 1, showToc, themeVars, uiMeasurer);
                vectorPages.push(vp);
            });

            if (appendixAtoms.length > 0) {
                const atomsH = appendixAtoms.reduce((s, a) => s + a.height, 0);
                const pageH = Math.max(320, PAD_TOP + atomsH + FOOTER_H + PAD_BOTTOM);
                const vp = new VectorPageStream(PAGE_W, pageH);
                vp.fillRect(0, 0, PAGE_W, pageH, themeVars.bg);
                renderAtomsOnVectorPage(vp, appendixAtoms, PAD_TOP, themeVars, uiMeasurer);
                drawVectorPageFooter(vp, vectorPages.length + 1, showToc, themeVars, uiMeasurer);
                vectorPages.push(vp);
            }
        } else {
            // Standard 9:16 mobile portrait pagination (375 x 667 pt) with line-by-line pagination
            const maxContentH = PAGE_H - PAD_TOP - PAD_BOTTOM - FOOTER_H;

            const allBodyAtoms = [];
            preparedTurns.forEach((turn, tIdx) => {
                if (tIdx > 0) {
                    allBodyAtoms.push({ kind: 'spacer', height: 18, isUserBg: false });
                }
                allBodyAtoms.push(...buildTurnFlowAtoms(turn, dividerMode, bodyFontTag, themeVars, bodyMeasurer, uiMeasurer));
            });

            // Pack body atoms into 667pt pages line-by-line
            const paginateAtoms = (atomList, firstPageReservedH = 0) => {
                const pages = [];
                let curList = [];
                let curH = 0;
                let limitH = maxContentH - firstPageReservedH;

                const flushPage = () => {
                    // Trim trailing non-user spacers
                    while (curList.length > 0 && curList[curList.length - 1].kind === 'spacer' && !curList[curList.length - 1].isUserBg) {
                        curList.pop();
                    }
                    if (curList.length > 0) {
                        pages.push(curList);
                    }
                    curList = [];
                    curH = 0;
                    limitH = maxContentH;
                };

                for (let i = 0; i < atomList.length; i++) {
                    const atom = atomList[i];
                    // Skip leading non-user spacers at top of a new page
                    if (curList.length === 0 && atom.kind === 'spacer' && !atom.isUserBg) {
                        continue;
                    }
                    // Lookahead if atom has keepWithNext (prevent orphaned divider or role header at bottom of page)
                    let neededH = atom.height;
                    if (atom.keepWithNext && i + 1 < atomList.length) {
                        neededH += atomList[i + 1].height;
                        if (atomList[i + 1].keepWithNext && i + 2 < atomList.length) {
                            neededH += atomList[i + 2].height;
                        }
                    }

                    if (curList.length > 0 && curH + neededH > limitH) {
                        flushPage();
                    }
                    curList.push(atom);
                    curH += atom.height;
                }
                flushPage();
                return pages;
            };

            const packedBodyPages = paginateAtoms(allBodyAtoms, showToc ? 0 : 72);
            const packedAppendixPages = appendixAtoms.length > 0 ? paginateAtoms(appendixAtoms, 0) : [];

            // Split TOC into pages dynamically based on actual bucket wrapping height
            const tocRowChunks = [];
            if (showToc) {
                const allTocRows = preparedTurns.map(t => ({
                    type: 'turn',
                    layerNum: t.layerNum,
                    label: t.label,
                    preview: t.preview
                }));
                if (appendixAtoms.length > 0) {
                    allTocRows.push({
                        type: 'appendix',
                        label: `附：折叠内容尾注（${appendixNotes.length} 处）`,
                        preview: ''
                    });
                }

                let firstPageY = PAD_TOP + 72 + 20;
                let rx = PAD_X;
                for (const b of tocBuckets) {
                    const bw = measureTextWidthPt(b.label, 12, uiMeasurer);
                    if (rx + bw > PAGE_W - PAD_X && rx > PAD_X) {
                        rx = PAD_X;
                        firstPageY += 20;
                    }
                    rx += bw + 14;
                }
                firstPageY += 30;

                const maxTocBottomY = PAGE_H - PAD_BOTTOM - FOOTER_H;
                let curChunk = [];
                let curY = firstPageY;
                for (const row of allTocRows) {
                    const rowH = row.preview ? 44 : 28;
                    if (curChunk.length > 0 && curY + rowH > maxTocBottomY) {
                        tocRowChunks.push(curChunk);
                        curChunk = [];
                        curY = PAD_TOP + 22;
                    }
                    curChunk.push(row);
                    curY += rowH;
                }
                if (curChunk.length > 0) {
                    tocRowChunks.push(curChunk);
                }
            }
            const tocPagesCount = tocRowChunks.length;

            // Map layerNum -> 1-based page number
            const layerPageNumMap = new Map();
            packedBodyPages.forEach((atoms, pIdx) => {
                const pageNum = tocPagesCount + pIdx + 1;
                for (const a of atoms) {
                    if (a.layerNum !== null && a.layerNum !== undefined && !layerPageNumMap.has(a.layerNum)) {
                        layerPageNumMap.set(a.layerNum, pageNum);
                    }
                }
            });
            const appendixStartPageNum = tocPagesCount + packedBodyPages.length + 1;

            // 1. Render TOC pages
            tocRowChunks.forEach((chunk, cIdx) => {
                const vp = new VectorPageStream(PAGE_W, PAGE_H);
                vp.fillRect(0, 0, PAGE_W, PAGE_H, themeVars.bg);
                drawVectorTocPage(vp, cIdx === 0, chunk, layerPageNumMap, appendixStartPageNum, cIdx + 1);
                vectorPages.push(vp);
            });

            // 2. Render Body pages
            packedBodyPages.forEach((atoms, pIdx) => {
                const vp = new VectorPageStream(PAGE_W, PAGE_H);
                vp.fillRect(0, 0, PAGE_W, PAGE_H, themeVars.bg);
                let startY = PAD_TOP;
                if (!showToc && pIdx === 0) {
                    startY += drawVectorDocHeader(vp, startY, name2, metaText, bodyFontTag, themeVars, bodyMeasurer, uiMeasurer);
                }
                renderAtomsOnVectorPage(vp, atoms, startY, themeVars, uiMeasurer);
                drawVectorPageFooter(vp, vectorPages.length + 1, showToc, themeVars, uiMeasurer);
                vectorPages.push(vp);
            });

            // 3. Render Appendix pages
            packedAppendixPages.forEach((atoms) => {
                const vp = new VectorPageStream(PAGE_W, PAGE_H);
                vp.fillRect(0, 0, PAGE_W, PAGE_H, themeVars.bg);
                renderAtomsOnVectorPage(vp, atoms, PAD_TOP, themeVars, uiMeasurer);
                drawVectorPageFooter(vp, vectorPages.length + 1, showToc, themeVars, uiMeasurer);
                vectorPages.push(vp);
            });
        }

        const pdfChunks = await buildVectorPdfBinary(vectorPages, sharedAvatars, fontSpecs);
        downloadFile(`${name2}_${dateStr}.pdf`, pdfChunks, 'application/pdf');
        toastr.success(`已导出手机版矢量 PDF（共 ${vectorPages.length} 页）`);
    } catch (err) {
        console.error('[PrettyChatExport] PDF export failed:', err);
        toastr.error(`导出 PDF 失败：${err?.message || err}`);
    }
}
