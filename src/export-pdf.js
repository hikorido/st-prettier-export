import { settings } from './settings.js';
import { escapeHtml, escapeAttr, downloadFile } from './utils.js';
import { buildPdfFontConfigAsync } from './fonts.js';
import {
    HTML_THEME_PRESETS,
    normalizeHtmlThemeId,
    detectTavernThemeColors,
} from './themes.js';
import { scanChatState, parseMessage } from './rules.js';
import { getExportLayers, buildRangeLabel } from './range.js';
import { resolveAvatarUrlForMessage, fetchAvatarDataUrl } from './export-html.js';

const MOBILE_PDF_WIDTH_PX = 375;
const MOBILE_PDF_PAGE_HEIGHT_PX = 667;
const PAD_X = 20;
const PAD_TOP = 32;
const PAD_BOTTOM = 28;
const FOOTER_H = 26;
const CONTENT_W = MOBILE_PDF_WIDTH_PX - PAD_X * 2;
const PX_TO_PT = 72 / 96; // 375px -> 281.25pt, 667px -> 500.25pt
const RENDER_SCALE = 2;   // 2x Retina canvas
const JPEG_QUALITY = 0.88;
const SANS_FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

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
 * Assemble a native multi-page PDF binary with embedded JPEG page canvases
 * and clickable internal Link annotations (/Subtype /Link /Dest).
 */
function buildPdfBinaryFromPages(pages, anchorTargetMap) {
    let nextId = 3;
    const pageRecords = pages.map(p => {
        const pageObjId = nextId++;
        const imgObjId = nextId++;
        const contentObjId = nextId++;
        const validLinks = (p.links || []).filter(l => anchorTargetMap.has(l.targetId));
        const annotIds = validLinks.map(() => nextId++);
        return {
            ...p,
            pageObjId,
            imgObjId,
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

    pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    beginObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>');
    endObj();

    const kidsRefs = pageRecords.map(r => `${r.pageObjId} 0 R`).join(' ');
    beginObj(2);
    pushStr(`<< /Type /Pages /Count ${pageRecords.length} /Kids [ ${kidsRefs} ] >>`);
    endObj();

    for (const rec of pageRecords) {
        const wPt = (rec.widthPx * PX_TO_PT).toFixed(2);
        const hPt = (rec.heightPx * PX_TO_PT).toFixed(2);
        const annotsPart = rec.annotIds.length > 0
            ? ` /Annots [ ${rec.annotIds.map(id => `${id} 0 R`).join(' ')} ]`
            : '';

        beginObj(rec.pageObjId);
        pushStr(
            `<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ${wPt} ${hPt} ]` +
            ` /Resources << /XObject << /Im0 ${rec.imgObjId} 0 R >> >>` +
            ` /Contents ${rec.contentObjId} 0 R${annotsPart} >>`
        );
        endObj();

        beginObj(rec.imgObjId);
        pushStr(
            `<< /Type /XObject /Subtype /Image /Width ${rec.canvasWidth} /Height ${rec.canvasHeight}` +
            ` /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${rec.jpegBytes.byteLength} >>\nstream\n`
        );
        pushBytes(rec.jpegBytes);
        pushStr('\nendstream');
        endObj();

        const contentStr = `q\n${wPt} 0 0 ${hPt} 0 0 cm\n/Im0 Do\nQ`;
        const contentBytes = asciiBytes(contentStr);
        beginObj(rec.contentObjId);
        pushStr(`<< /Length ${contentBytes.byteLength} >>\nstream\n`);
        pushBytes(contentBytes);
        pushStr('\nendstream');
        endObj();

        for (let k = 0; k < rec.validLinks.length; k++) {
            const link = rec.validLinks[k];
            const annotId = rec.annotIds[k];
            const target = anchorTargetMap.get(link.targetId);
            const targetPageRec = pageRecords[target.pageIndex];
            const targetPageHPt = targetPageRec.heightPx * PX_TO_PT;
            const destTopPt = Math.max(0, targetPageHPt - Math.max(0, target.yPx - 10) * PX_TO_PT).toFixed(2);

            const x1 = Math.max(0, link.x * PX_TO_PT).toFixed(2);
            const y2 = Math.max(0, (rec.heightPx - link.y) * PX_TO_PT).toFixed(2);
            const x2 = Math.max(0, (link.x + link.w) * PX_TO_PT).toFixed(2);
            const y1 = Math.max(0, (rec.heightPx - (link.y + link.h)) * PX_TO_PT).toFixed(2);

            beginObj(annotId);
            pushStr(
                `<< /Type /Annot /Subtype /Link /Rect [ ${x1} ${y1} ${x2} ${y2} ]` +
                ` /Border [ 0 0 0 ] /Dest [ ${targetPageRec.pageObjId} 0 R /XYZ 0 ${destTopPt} null ] >>`
            );
            endObj();
        }
    }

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
 * Load an image from DataURL into HTMLImageElement in memory (no DOM attachment).
 */
function loadImageFromDataUrl(dataUrl) {
    if (!dataUrl) return Promise.resolve(null);
    return new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = dataUrl;
    });
}

/**
 * Extract readable structured lines from an HTML widget snippet without mounting any iframe or touching main DOM.
 */
function extractWidgetStructuredLines(widgetHtml) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(widgetHtml || ''), 'text/html');
    doc.querySelectorAll('script, style, noscript, svg').forEach(el => el.remove());

    // Insert line breaks after block elements so text doesn't glue together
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
            if (node.tagName === 'TR' && child.nodeType === Node.ELEMENT_NODE) {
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
 * Tokenize a paragraph string into styled inline spans:
 * - **bold** -> weight: 'bold'
 * - *italic* -> style: 'italic', color: em
 * - “quote”  -> color: quote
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

const PUNCT_NO_START = new Set([
    '，', '。', '！', '？', '、', '；', '：', '”', '’', '）', '】', '》', '〉', '」', '』', '…', '—',
    ',', '.', '!', '?', ';', ':', ')', ']', '}'
]);

/**
 * Wrap styled inline spans into lines that fit within maxWidth using offscreen Canvas 2D measureText.
 */
function wrapRichParagraphLines(ctx, paragraphText, maxWidth, fontFamily, fontSizePx, themeVars) {
    const rawLines = String(paragraphText || '').split('\n');
    const outLines = [];

    const buildFontStr = (span) => {
        const stylePart = span.italic ? 'italic ' : '';
        const weightPart = span.bold ? '600 ' : '';
        return `${stylePart}${weightPart}${fontSizePx}px ${fontFamily}`;
    };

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
            const font = buildFontStr(span);
            ctx.font = font;
            // Split into atomic grapheme/word units (CJK char by char, ASCII words kept together unless too long)
            const units = span.text.match(/[\u0021-\u007e]+|\s+|[\s\S]/g) || [];
            let pendingText = '';
            let pendingW = 0;

            const flushPending = () => {
                if (!pendingText) return;
                curSegments.push({
                    text: pendingText,
                    x: curX,
                    w: pendingW,
                    font,
                    color: span.color
                });
                curX += pendingW;
                pendingText = '';
                pendingW = 0;
            };

            const pushCharByChar = (str) => {
                for (const ch of str) {
                    const cw = ctx.measureText(ch).width;
                    if (curX + pendingW + cw > maxWidth && (curSegments.length > 0 || pendingText.length > 0) && !PUNCT_NO_START.has(ch)) {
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
                const uw = ctx.measureText(unit).width;
                if (uw > maxWidth) {
                    pushCharByChar(unit);
                    continue;
                }
                if (curX + pendingW + uw > maxWidth && (curSegments.length > 0 || pendingText.length > 0)) {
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
 * Wrap plain text into string lines within maxWidth.
 */
function wrapPlainLines(ctx, text, maxWidth, fontStr) {
    ctx.font = fontStr;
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
            const cw = ctx.measureText(ch).width;
            if (curW + cw > maxWidth && cur.length > 0 && !PUNCT_NO_START.has(ch)) {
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

function truncateSingleLine(ctx, text, maxWidth, fontStr) {
    ctx.font = fontStr;
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (ctx.measureText(clean).width <= maxWidth) return clean;
    let out = '';
    for (const ch of clean) {
        if (ctx.measureText(out + ch + '…').width > maxWidth) break;
        out += ch;
    }
    return out + '…';
}

function drawRoundedRect(ctx, x, y, w, h, r, fillStyle, strokeStyle = null) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    if (fillStyle) {
        ctx.fillStyle = fillStyle;
        ctx.fill();
    }
    if (strokeStyle) {
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = 1;
        ctx.stroke();
    }
}

/**
 * Draw gradient fade turn divider identical to HTML export (.turn-divider).
 */
function drawTurnDivider(ctx, y, mode, labelText, themeVars) {
    if (mode === 'none') return;
    const midY = y + 8;
    const leftX = PAD_X;
    const rightX = MOBILE_PDF_WIDTH_PX - PAD_X;

    if (mode === 'line' || !labelText) {
        const grad = ctx.createLinearGradient(leftX, midY, rightX, midY);
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(0.15, themeVars.border);
        grad.addColorStop(0.85, themeVars.border);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(leftX, midY);
        ctx.lineTo(rightX, midY);
        ctx.stroke();
        return;
    }

    ctx.font = `11px ${SANS_FONT}`;
    ctx.fillStyle = themeVars.muted;
    ctx.textBaseline = 'middle';
    const textW = ctx.measureText(labelText).width;
    const centerX = MOBILE_PDF_WIDTH_PX / 2;
    const gap = 12;
    const lineLeftEnd = Math.max(leftX, centerX - textW / 2 - gap);
    const lineRightStart = Math.min(rightX, centerX + textW / 2 + gap);

    if (lineLeftEnd > leftX) {
        const gradL = ctx.createLinearGradient(leftX, midY, lineLeftEnd, midY);
        gradL.addColorStop(0, 'rgba(0,0,0,0)');
        gradL.addColorStop(0.35, themeVars.border);
        gradL.addColorStop(1, themeVars.border);
        ctx.strokeStyle = gradL;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(leftX, midY);
        ctx.lineTo(lineLeftEnd, midY);
        ctx.stroke();
    }
    if (rightX > lineRightStart) {
        const gradR = ctx.createLinearGradient(rightX, midY, lineRightStart, midY);
        gradR.addColorStop(0, 'rgba(0,0,0,0)');
        gradR.addColorStop(0.35, themeVars.border);
        gradR.addColorStop(1, themeVars.border);
        ctx.strokeStyle = gradR;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(lineRightStart, midY);
        ctx.lineTo(rightX, midY);
        ctx.stroke();
    }

    ctx.fillText(labelText, centerX - textW / 2, midY);
}

/**
 * Pre-layout a single message into a self-contained drawable block with exact height.
 */
function layoutMessageBlock(mCtx, msgData, bodyFontFamily, themeVars) {
    const isUser = msgData.isUser;
    const boxPadX = isUser ? 16 : 0;
    const boxPadY = isUser ? 14 : 0;
    const innerW = CONTENT_W - boxPadX * 2;
    const fontSize = 15.5;
    const lineHeight = 27.5;
    const paraGap = 11;

    let curY = boxPadY;

    // 1. Role header row
    const hasAvatar = Boolean(msgData.avatarImg);
    const roleH = hasAvatar ? 24 : 18;
    const roleY = curY;
    curY += roleH + 8;

    // Measure tail refs for Mode C (appendix links on role row right side)
    const refItems = [];
    if (msgData.roleRefs && msgData.roleRefs.length > 0) {
        mCtx.font = `11px ${SANS_FONT}`;
        let rx = PAD_X + CONTENT_W - boxPadX;
        for (let i = msgData.roleRefs.length - 1; i >= 0; i--) {
            const ref = msgData.roleRefs[i];
            const rw = mCtx.measureText(ref.label).width;
            rx -= rw;
            refItems.unshift({
                ...ref,
                x: rx,
                y: roleY + (roleH - 14) / 2,
                w: rw,
                h: 16
            });
            rx -= 8;
        }
    }

    // 2. Mode B inline collapsed blocks (left thin border line, no background box)
    const inlineFoldLayouts = [];
    if (msgData.inlineFolds && msgData.inlineFolds.length > 0) {
        const foldFont = `12px ${SANS_FONT}`;
        const foldTitleFont = `11px ${SANS_FONT}`;
        const foldLineH = 19;
        const foldAvailW = innerW - 12;

        for (const fold of msgData.inlineFolds) {
            const startY = curY + 2;
            const titleText = decodeHtmlEntities(fold.title);
            const bodyText = decodeHtmlEntities(fold.content);
            const wrappedLines = wrapPlainLines(mCtx, bodyText, foldAvailW, foldFont);
            const blockH = 16 + wrappedLines.length * foldLineH;
            inlineFoldLayouts.push({
                y: startY,
                h: blockH,
                titleText,
                foldTitleFont,
                foldFont,
                foldLineH,
                lines: wrappedLines
            });
            curY = startY + blockH + 10;
        }
    }

    // 3. Body paragraphs and widget blocks
    const bodyItemLayouts = [];
    for (let i = 0; i < msgData.bodyBlocks.length; i++) {
        const blk = msgData.bodyBlocks[i];
        if (blk.type === 'widget') {
            const wPadX = 12;
            const wPadY = 10;
            const wAvailW = innerW - wPadX * 2;
            const wFont = `12px ${SANS_FONT}`;
            const wLineH = 19;
            const wrappedWidgetLines = [];
            for (const rawLine of blk.lines) {
                const sub = wrapPlainLines(mCtx, rawLine, wAvailW, wFont);
                wrappedWidgetLines.push(...sub);
            }
            if (wrappedWidgetLines.length === 0) continue;
            const boxH = wPadY * 2 + wrappedWidgetLines.length * wLineH;
            bodyItemLayouts.push({
                type: 'widget',
                y: curY + 2,
                h: boxH,
                padX: wPadX,
                padY: wPadY,
                font: wFont,
                lineH: wLineH,
                lines: wrappedWidgetLines
            });
            curY += boxH + 12;
        } else if (blk.type === 'paragraph') {
            const lines = wrapRichParagraphLines(mCtx, blk.text, innerW, bodyFontFamily, fontSize, themeVars);
            if (lines.length === 0) continue;
            const pH = lines.length * lineHeight;
            bodyItemLayouts.push({
                type: 'paragraph',
                y: curY,
                h: pH,
                lineH: lineHeight,
                lines
            });
            curY += pH + paraGap;
        }
    }

    if (bodyItemLayouts.length > 0 && bodyItemLayouts[bodyItemLayouts.length - 1].type === 'paragraph') {
        curY -= paraGap;
    }

    const totalHeight = Math.ceil(curY + boxPadY);

    return {
        height: totalHeight,
        draw(ctx, topY, pageLinksOut) {
            const leftX = PAD_X + boxPadX;
            if (isUser) {
                drawRoundedRect(ctx, PAD_X, topY, CONTENT_W, totalHeight, 5, themeVars.userBg);
            }

            // Draw Role Header
            let nameX = leftX;
            const roleMidY = topY + roleY + roleH / 2;
            if (hasAvatar && msgData.avatarImg) {
                const r = 12;
                const cx = leftX + r;
                const cy = roleMidY;
                ctx.save();
                ctx.beginPath();
                ctx.arc(cx, cy, r, 0, Math.PI * 2);
                ctx.closePath();
                ctx.clip();
                try {
                    ctx.drawImage(msgData.avatarImg, leftX, cy - r, r * 2, r * 2);
                } catch {}
                ctx.restore();
                ctx.strokeStyle = themeVars.border;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.arc(cx, cy, r, 0, Math.PI * 2);
                ctx.stroke();
                nameX += 32;
            }

            ctx.font = `600 12px ${SANS_FONT}`;
            ctx.fillStyle = themeVars.muted;
            ctx.textBaseline = 'middle';
            ctx.fillText(msgData.sender, nameX, roleMidY);

            // Draw Mode C tail reference links
            for (const ref of refItems) {
                const absY = topY + ref.y;
                ctx.font = `11px ${SANS_FONT}`;
                ctx.fillStyle = themeVars.muted;
                ctx.textBaseline = 'top';
                ctx.fillText(ref.label, ref.x, absY + 2);

                ctx.save();
                ctx.strokeStyle = themeVars.border;
                ctx.lineWidth = 1;
                ctx.setLineDash([2, 2]);
                ctx.beginPath();
                ctx.moveTo(ref.x, absY + 15);
                ctx.lineTo(ref.x + ref.w, absY + 15);
                ctx.stroke();
                ctx.restore();

                pageLinksOut.push({
                    targetId: ref.targetId,
                    x: ref.x - 3,
                    y: absY - 2,
                    w: ref.w + 6,
                    h: ref.h + 4
                });
            }

            // Draw Mode B inline folds
            for (const fold of inlineFoldLayouts) {
                const fy = topY + fold.y;
                ctx.strokeStyle = themeVars.border;
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(leftX + 1, fy + 2);
                ctx.lineTo(leftX + 1, fy + fold.h - 2);
                ctx.stroke();

                ctx.font = fold.foldTitleFont;
                ctx.fillStyle = themeVars.muted;
                ctx.textBaseline = 'top';
                ctx.fillText(fold.titleText, leftX + 11, fy);

                ctx.font = fold.foldFont;
                fold.lines.forEach((ln, idx) => {
                    ctx.fillText(ln, leftX + 11, fy + 16 + idx * fold.foldLineH);
                });
            }

            // Draw Body Items
            for (const item of bodyItemLayouts) {
                const iy = topY + item.y;
                if (item.type === 'paragraph') {
                    ctx.textBaseline = 'alphabetic';
                    item.lines.forEach((segList, lineIdx) => {
                        const baselineY = iy + lineIdx * item.lineH + 19;
                        for (const seg of segList) {
                            ctx.font = seg.font;
                            ctx.fillStyle = seg.color;
                            ctx.fillText(seg.text, leftX + seg.x, baselineY);
                        }
                    });
                } else if (item.type === 'widget') {
                    drawRoundedRect(ctx, leftX, iy, innerW, item.h, 5, null, themeVars.border);
                    ctx.font = item.font;
                    ctx.fillStyle = themeVars.muted;
                    ctx.textBaseline = 'top';
                    item.lines.forEach((ln, idx) => {
                        ctx.fillText(ln, leftX + item.padX, iy + item.padY + idx * item.lineH);
                    });
                }
            }
        }
    };
}

/**
 * Pre-layout an Appendix note block for Mode C.
 */
function layoutAppendixNoteBlock(mCtx, note, themeVars) {
    const bodyFont = `12.5px ${SANS_FONT}`;
    const lineH = 20;
    const availW = CONTENT_W - 12;
    const bodyText = decodeHtmlEntities(note.content);
    const titleText = `[${note.seq}] ${note.layerLabel} · ${decodeHtmlEntities(note.title)}`;
    const lines = wrapPlainLines(mCtx, bodyText, availW, bodyFont);
    const headH = 20;
    const bodyH = lines.length * lineH;
    const totalH = headH + bodyH;

    return {
        height: totalH,
        noteId: note.noteId,
        draw(ctx, topY, pageLinksOut) {
            ctx.font = `600 12.5px ${SANS_FONT}`;
            ctx.fillStyle = themeVars.text;
            ctx.textBaseline = 'top';
            const maxTitleW = CONTENT_W - 76;
            const displayTitle = truncateSingleLine(ctx, titleText, maxTitleW, `600 12.5px ${SANS_FONT}`);
            ctx.fillText(displayTitle, PAD_X, topY);

            const backText = '↩ 返回正文';
            ctx.font = `11px ${SANS_FONT}`;
            ctx.fillStyle = themeVars.muted;
            const bw = ctx.measureText(backText).width;
            const bx = MOBILE_PDF_WIDTH_PX - PAD_X - bw;
            ctx.fillText(backText, bx, topY + 1);
            pageLinksOut.push({
                targetId: note.backAnchorId,
                x: bx - 4,
                y: topY - 3,
                w: bw + 8,
                h: 20
            });

            const bodyTop = topY + headH;
            ctx.strokeStyle = themeVars.border;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(PAD_X + 1, bodyTop + 2);
            ctx.lineTo(PAD_X + 1, bodyTop + bodyH - 2);
            ctx.stroke();

            ctx.font = bodyFont;
            ctx.fillStyle = themeVars.muted;
            lines.forEach((ln, idx) => {
                ctx.fillText(ln, PAD_X + 11, bodyTop + idx * lineH);
            });
        }
    };
}

/**
 * Draw the document header (Character title + metadata + bottom border line) and return its height.
 */
function drawDocHeader(ctx, topY, titleText, metaText, bodyFontFamily, themeVars) {
    ctx.font = `23px ${bodyFontFamily}`;
    ctx.fillStyle = themeVars.text;
    ctx.textBaseline = 'top';
    const cleanTitle = truncateSingleLine(ctx, titleText, CONTENT_W, `23px ${bodyFontFamily}`);
    ctx.fillText(cleanTitle, PAD_X, topY);

    ctx.font = `12px ${SANS_FONT}`;
    ctx.fillStyle = themeVars.muted;
    ctx.fillText(metaText, PAD_X, topY + 32);

    const lineY = topY + 58;
    ctx.strokeStyle = themeVars.accent || themeVars.text;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD_X, lineY);
    ctx.lineTo(MOBILE_PDF_WIDTH_PX - PAD_X, lineY);
    ctx.stroke();

    return 78; // Total height including bottom margin
}

/**
 * Draw page footer (left "↑ 目录" link if showBackToToc, right page number).
 */
function drawPageFooter(ctx, pageHeightPx, pageNum, showBackToToc, themeVars, pageLinksOut) {
    const footerY = pageHeightPx - PAD_BOTTOM - 12;
    ctx.font = `11px ${SANS_FONT}`;
    ctx.fillStyle = themeVars.muted;
    ctx.textBaseline = 'top';

    if (showBackToToc) {
        const backLabel = '↑ 目录';
        const bw = ctx.measureText(backLabel).width;
        ctx.fillText(backLabel, PAD_X, footerY);
        pageLinksOut.push({
            targetId: 'pdf-toc',
            x: PAD_X - 4,
            y: footerY - 4,
            w: bw + 10,
            h: 20
        });
    }

    const numStr = String(pageNum);
    const nw = ctx.measureText(numStr).width;
    ctx.fillText(numStr, MOBILE_PDF_WIDTH_PX - PAD_X - nw, footerY);
}

/**
 * Render an offscreen Canvas 2D page at 2x Retina scale and encode to JPEG Uint8Array.
 */
function createPageCanvasAndRender(widthPx, heightPx, bgHex, drawFn) {
    const canvas = document.createElement('canvas');
    canvas.width = widthPx * RENDER_SCALE;
    canvas.height = heightPx * RENDER_SCALE;
    const ctx = canvas.getContext('2d');
    ctx.scale(RENDER_SCALE, RENDER_SCALE);

    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, widthPx, heightPx);

    const links = [];
    drawFn(ctx, links);

    const jpegDataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    const jpegBytes = dataUrlToUint8Array(jpegDataUrl);

    return {
        widthPx,
        heightPx,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        jpegBytes,
        links
    };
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

    const dateStr = new Date().toISOString().slice(0, 10);
    const { bodyFontFamily } = await buildPdfFontConfigAsync();
    const avatarDataUrlCache = new Map();
    const avatarImgCache = new Map();

    // Pure in-memory measurement canvas (never attached to DOM!)
    const measureCanvas = document.createElement('canvas');
    measureCanvas.width = MOBILE_PDF_WIDTH_PX;
    measureCanvas.height = 100;
    const mCtx = measureCanvas.getContext('2d');

    let exportedMsgCount = 0;
    let appendixSeq = 0;
    const appendixNotes = [];
    const preparedTurns = [];

    for (const layer of selectedLayers) {
        const turnLabel = layer.isOpening ? '开场白' : `第 ${layer.layerNum} 层`;
        const msgLayouts = [];
        const previewSnippets = [];

        for (const m of layer.messages) {
            const isUser = Boolean(m.is_user);
            const sender = String(m.name || (isUser ? name1 : name2));
            const { cleanText, collapsedBlocks, widgets } = parseMessage(m.mes, false, scanState);

            // Split cleanText into paragraph or widget blocks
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

            let avatarImg = null;
            if (showAvatar) {
                const avatarUrl = resolveAvatarUrlForMessage(m, ctx);
                if (avatarUrl) {
                    if (avatarImgCache.has(avatarUrl)) {
                        avatarImg = avatarImgCache.get(avatarUrl);
                    } else {
                        const dataUrl = await fetchAvatarDataUrl(avatarUrl, avatarDataUrlCache);
                        avatarImg = await loadImageFromDataUrl(dataUrl);
                        avatarImgCache.set(avatarUrl, avatarImg);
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

            const msgLayout = layoutMessageBlock(mCtx, {
                isUser,
                sender,
                avatarImg,
                inlineFolds,
                roleRefs,
                bodyBlocks
            }, bodyFontFamily, themeVars);

            msgLayouts.push(msgLayout);
        }

        if (msgLayouts.length > 0) {
            let dividerText = '';
            if (dividerMode === 'layer') {
                dividerText = turnLabel;
            } else if (dividerMode === 'number') {
                dividerText = String(layer.layerNum).padStart(2, '0');
            }
            const joinedPreview = previewSnippets.join(' ').trim();
            const turnPreview = joinedPreview
                ? truncateSingleLine(mCtx, joinedPreview, CONTENT_W - 10, `12px ${bodyFontFamily}`)
                : '…';

            preparedTurns.push({
                layerNum: layer.layerNum,
                isOpening: layer.isOpening,
                label: turnLabel,
                dividerText,
                preview: turnPreview,
                msgLayouts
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

        const appendixLayouts = appendixNotes.map(n => layoutAppendixNoteBlock(mCtx, n, themeVars));
        const anchorTargetMap = new Map();
        const pageDataList = [];

        // Helper to draw TOC page content
        const drawTocChunk = (ctx, links, isFirstTocPage, rows, layerPageNumMap, appendixPageNum, pageNum) => {
            let curY = PAD_TOP;
            if (isFirstTocPage) {
                anchorTargetMap.set('pdf-toc', { pageIndex: pageNum - 1, yPx: PAD_TOP });
                curY += drawDocHeader(ctx, curY, name2, metaText, bodyFontFamily, themeVars);

                ctx.font = `11px ${SANS_FONT}`;
                ctx.fillStyle = themeVars.muted;
                ctx.textBaseline = 'top';
                ctx.fillText('目录', PAD_X, curY);
                curY += 20;

                // Range bar links
                ctx.font = `12.5px ${SANS_FONT}`;
                let rx = PAD_X;
                for (const b of tocBuckets) {
                    const bw = ctx.measureText(b.label).width;
                    if (rx + bw > MOBILE_PDF_WIDTH_PX - PAD_X && rx > PAD_X) {
                        rx = PAD_X;
                        curY += 22;
                    }
                    ctx.fillStyle = b.targetId === 'pdf-appendix-top' ? (themeVars.accent || themeVars.text) : themeVars.text;
                    ctx.fillText(b.label, rx, curY);
                    links.push({
                        targetId: b.targetId,
                        x: rx - 3,
                        y: curY - 3,
                        w: bw + 6,
                        h: 20
                    });
                    rx += bw + 14;
                }
                curY += 26;

                ctx.strokeStyle = themeVars.border;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(PAD_X, curY);
                ctx.lineTo(MOBILE_PDF_WIDTH_PX - PAD_X, curY);
                ctx.stroke();
                curY += 10;
            } else {
                ctx.font = `11px ${SANS_FONT}`;
                ctx.fillStyle = themeVars.muted;
                ctx.textBaseline = 'top';
                ctx.fillText('目录（续）', PAD_X, curY);
                curY += 22;
            }

            // Draw TOC rows
            rows.forEach((row, rIdx) => {
                const rowTop = curY;
                const isApp = row.type === 'appendix';
                const pNum = isApp ? appendixPageNum : (layerPageNumMap.get(row.layerNum) || 2);
                const pNumStr = String(pNum).padStart(2, '0');
                const targetId = isApp ? 'pdf-appendix-top' : `pdf-layer-${row.layerNum}`;

                ctx.font = `13px ${SANS_FONT}`;
                ctx.fillStyle = isApp ? themeVars.muted : themeVars.text;
                ctx.textBaseline = 'top';
                ctx.fillText(row.label, PAD_X, rowTop + 6);

                ctx.font = `11px ${SANS_FONT}`;
                ctx.fillStyle = themeVars.muted;
                const nw = ctx.measureText(pNumStr).width;
                ctx.fillText(pNumStr, MOBILE_PDF_WIDTH_PX - PAD_X - nw, rowTop + 8);

                if (row.preview) {
                    ctx.font = `12px ${bodyFontFamily}`;
                    ctx.fillStyle = themeVars.muted;
                    ctx.fillText(row.preview, PAD_X, rowTop + 26);
                }

                const rowH = row.preview ? 48 : 32;
                links.push({
                    targetId,
                    x: PAD_X,
                    y: rowTop,
                    w: CONTENT_W,
                    h: rowH
                });

                curY += rowH;
                if (rIdx < rows.length - 1) {
                    ctx.save();
                    ctx.strokeStyle = themeVars.border;
                    ctx.lineWidth = 1;
                    ctx.setLineDash([3, 3]);
                    ctx.beginPath();
                    ctx.moveTo(PAD_X, curY);
                    ctx.lineTo(MOBILE_PDF_WIDTH_PX - PAD_X, curY);
                    ctx.stroke();
                    ctx.restore();
                }
            });

            drawPageFooter(ctx, Math.max(MOBILE_PDF_PAGE_HEIGHT_PX, curY + PAD_BOTTOM + FOOTER_H), pageNum, false, themeVars, links);
        };

        if (pageStructure === 'continuous') {
            // Dynamic height per page (no split inside turns)
            const allTocRows = preparedTurns.map(t => ({
                type: 'turn',
                layerNum: t.layerNum,
                label: t.label,
                preview: t.preview
            }));
            if (appendixLayouts.length > 0) {
                allTocRows.push({
                    type: 'appendix',
                    label: `附：折叠内容尾注（${appendixLayouts.length} 处）`,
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
                const tocDynamicH = Math.max(MOBILE_PDF_PAGE_HEIGHT_PX, PAD_TOP + 150 + allTocRows.length * 48 + FOOTER_H + PAD_BOTTOM);
                const tocPage = createPageCanvasAndRender(MOBILE_PDF_WIDTH_PX, tocDynamicH, themeVars.bg, (ctx, links) => {
                    drawTocChunk(ctx, links, true, allTocRows, layerPageNumMap, appendixPageNum, 1);
                });
                pageDataList.push(tocPage);
            }

            preparedTurns.forEach((turn, idx) => {
                const pageIndex = pageDataList.length;
                const pageNum = pageIndex + 1;
                const includeDocHeader = !showToc && idx === 0;
                const dividerH = dividerMode === 'none' ? 0 : 32;
                const msgsTotalH = turn.msgLayouts.reduce((acc, m, mIdx) => acc + m.height + (mIdx > 0 ? 20 : 0), 0);
                const headerH = includeDocHeader ? 78 : 0;
                const pageH = Math.max(360, PAD_TOP + headerH + dividerH + msgsTotalH + FOOTER_H + PAD_BOTTOM);

                const page = createPageCanvasAndRender(MOBILE_PDF_WIDTH_PX, pageH, themeVars.bg, (ctx, links) => {
                    let curY = PAD_TOP;
                    anchorTargetMap.set(`pdf-layer-${turn.layerNum}`, { pageIndex, yPx: curY });
                    if (includeDocHeader) {
                        curY += drawDocHeader(ctx, curY, name2, metaText, bodyFontFamily, themeVars);
                    }
                    if (dividerMode !== 'none') {
                        drawTurnDivider(ctx, curY, dividerMode, turn.dividerText, themeVars);
                        curY += dividerH;
                    }
                    turn.msgLayouts.forEach(m => {
                        m.draw(ctx, curY, links);
                        curY += m.height + 20;
                    });
                    drawPageFooter(ctx, pageH, pageNum, showToc, themeVars, links);
                });
                pageDataList.push(page);
            });

            if (appendixLayouts.length > 0) {
                const pageIndex = pageDataList.length;
                const pageNum = pageIndex + 1;
                const notesTotalH = appendixLayouts.reduce((acc, n, nIdx) => acc + n.height + (nIdx > 0 ? 18 : 0), 0);
                const pageH = Math.max(360, PAD_TOP + 32 + notesTotalH + FOOTER_H + PAD_BOTTOM);

                const appPage = createPageCanvasAndRender(MOBILE_PDF_WIDTH_PX, pageH, themeVars.bg, (ctx, links) => {
                    let curY = PAD_TOP;
                    anchorTargetMap.set('pdf-appendix-top', { pageIndex, yPx: curY });
                    drawTurnDivider(ctx, curY, 'layer', '折叠内容尾注', themeVars);
                    curY += 32;
                    appendixLayouts.forEach(n => {
                        anchorTargetMap.set(n.noteId, { pageIndex, yPx: curY });
                        n.draw(ctx, curY, links);
                        curY += n.height + 18;
                    });
                    drawPageFooter(ctx, pageH, pageNum, showToc, themeVars, links);
                });
                pageDataList.push(appPage);
            }
        } else {
            // Paged 9:16 mobile portrait mode (375 x 667 px per page, auto-extending if a single message is taller than one page)
            const maxBodyH = MOBILE_PDF_PAGE_HEIGHT_PX - PAD_TOP - PAD_BOTTOM - FOOTER_H;

            // Build atomic body items (each turn's first message carries the turn divider)
            const atomicItems = [];
            if (!showToc) {
                atomicItems.push({
                    type: 'doc-header',
                    height: 78,
                    isTurnStart: false
                });
            }
            for (const turn of preparedTurns) {
                const dividerH = dividerMode === 'none' ? 0 : 32;
                turn.msgLayouts.forEach((mLayout, mIdx) => {
                    atomicItems.push({
                        type: 'msg',
                        isTurnStart: mIdx === 0,
                        layerNum: mIdx === 0 ? turn.layerNum : null,
                        dividerText: mIdx === 0 ? turn.dividerText : '',
                        dividerH: mIdx === 0 ? dividerH : 0,
                        msgLayout: mLayout,
                        height: (mIdx === 0 ? dividerH : 0) + mLayout.height
                    });
                });
            }

            // Pack atomic items into pages
            const packedBodyPages = [];
            let curPageItems = [];
            let curH = 0;

            for (const item of atomicItems) {
                const gap = curPageItems.length === 0 ? 0 : (item.isTurnStart ? 24 : 18);
                if (curPageItems.length > 0 && curH + gap + item.height > maxBodyH) {
                    packedBodyPages.push({ items: curPageItems, contentH: curH });
                    curPageItems = [item];
                    curH = item.height;
                } else {
                    curPageItems.push(item);
                    curH += gap + item.height;
                }
            }
            if (curPageItems.length > 0) {
                packedBodyPages.push({ items: curPageItems, contentH: curH });
            }

            // Pack appendix notes into pages
            const packedAppendixPages = [];
            let curAppItems = [];
            let curAppH = 0;
            appendixLayouts.forEach((nLayout, nIdx) => {
                const dividerH = nIdx === 0 ? 32 : 0;
                const itemH = dividerH + nLayout.height;
                const gap = curAppItems.length > 0 ? 18 : 0;
                if (curAppItems.length > 0 && curAppH + gap + itemH > maxBodyH) {
                    packedAppendixPages.push({ items: curAppItems, contentH: curAppH });
                    curAppItems = [{ nLayout, hasDivider: nIdx === 0, height: itemH }];
                    curAppH = itemH;
                } else {
                    curAppItems.push({ nLayout, hasDivider: nIdx === 0, height: itemH });
                    curAppH += gap + itemH;
                }
            });
            if (curAppItems.length > 0) {
                packedAppendixPages.push({ items: curAppItems, contentH: curAppH });
            }

            // Split TOC into pages if showToc
            const tocRowChunks = [];
            if (showToc) {
                const allTocRows = preparedTurns.map(t => ({
                    type: 'turn',
                    layerNum: t.layerNum,
                    label: t.label,
                    preview: t.preview
                }));
                if (appendixLayouts.length > 0) {
                    allTocRows.push({
                        type: 'appendix',
                        label: `附：折叠内容尾注（${appendixLayouts.length} 处）`,
                        preview: ''
                    });
                }
                const firstCap = 8;
                const nextCap = 11;
                if (allTocRows.length <= firstCap) {
                    tocRowChunks.push(allTocRows);
                } else {
                    tocRowChunks.push(allTocRows.slice(0, firstCap));
                    for (let i = firstCap; i < allTocRows.length; i += nextCap) {
                        tocRowChunks.push(allTocRows.slice(i, i + nextCap));
                    }
                }
            }
            const tocPagesCount = tocRowChunks.length;

            // Map layerNum -> 1-based page number
            const layerPageNumMap = new Map();
            packedBodyPages.forEach((p, pIdx) => {
                const pageNum = tocPagesCount + pIdx + 1;
                for (const item of p.items) {
                    if (item.layerNum !== null && item.layerNum !== undefined) {
                        layerPageNumMap.set(item.layerNum, pageNum);
                    }
                }
            });
            const appendixStartPageNum = tocPagesCount + packedBodyPages.length + 1;

            // 1. Render TOC pages
            tocRowChunks.forEach((chunk, cIdx) => {
                const pageNum = cIdx + 1;
                const page = createPageCanvasAndRender(MOBILE_PDF_WIDTH_PX, MOBILE_PDF_PAGE_HEIGHT_PX, themeVars.bg, (ctx, links) => {
                    drawTocChunk(ctx, links, cIdx === 0, chunk, layerPageNumMap, appendixStartPageNum, pageNum);
                });
                pageDataList.push(page);
            });

            // 2. Render Body pages
            packedBodyPages.forEach((packed, pIdx) => {
                const pageIndex = pageDataList.length;
                const pageNum = pageIndex + 1;
                const pageH = Math.max(MOBILE_PDF_PAGE_HEIGHT_PX, PAD_TOP + packed.contentH + FOOTER_H + PAD_BOTTOM);

                const page = createPageCanvasAndRender(MOBILE_PDF_WIDTH_PX, pageH, themeVars.bg, (ctx, links) => {
                    let curY = PAD_TOP;
                    packed.items.forEach((item, iIdx) => {
                        if (iIdx > 0) {
                            curY += item.isTurnStart ? 24 : 18;
                        }
                        if (item.type === 'doc-header') {
                            curY += drawDocHeader(ctx, curY, name2, metaText, bodyFontFamily, themeVars);
                        } else if (item.type === 'msg') {
                            if (item.layerNum !== null && item.layerNum !== undefined) {
                                anchorTargetMap.set(`pdf-layer-${item.layerNum}`, { pageIndex, yPx: curY });
                            }
                            if (item.dividerH > 0) {
                                drawTurnDivider(ctx, curY, dividerMode, item.dividerText, themeVars);
                                curY += item.dividerH;
                            }
                            item.msgLayout.draw(ctx, curY, links);
                            curY += item.msgLayout.height;
                        }
                    });
                    drawPageFooter(ctx, pageH, pageNum, showToc, themeVars, links);
                });
                pageDataList.push(page);
            });

            // 3. Render Appendix pages
            packedAppendixPages.forEach((packed) => {
                const pageIndex = pageDataList.length;
                const pageNum = pageIndex + 1;
                const pageH = Math.max(MOBILE_PDF_PAGE_HEIGHT_PX, PAD_TOP + packed.contentH + FOOTER_H + PAD_BOTTOM);

                const page = createPageCanvasAndRender(MOBILE_PDF_WIDTH_PX, pageH, themeVars.bg, (ctx, links) => {
                    let curY = PAD_TOP;
                    packed.items.forEach((item, iIdx) => {
                        if (iIdx > 0) curY += 18;
                        if (item.hasDivider) {
                            anchorTargetMap.set('pdf-appendix-top', { pageIndex, yPx: curY });
                            drawTurnDivider(ctx, curY, 'layer', '折叠内容尾注', themeVars);
                            curY += 32;
                        }
                        anchorTargetMap.set(item.nLayout.noteId, { pageIndex, yPx: curY });
                        item.nLayout.draw(ctx, curY, links);
                        curY += item.nLayout.height;
                    });
                    drawPageFooter(ctx, pageH, pageNum, showToc, themeVars, links);
                });
                pageDataList.push(page);
            });
        }

        const pdfChunks = buildPdfBinaryFromPages(pageDataList, anchorTargetMap);
        downloadFile(`${name2}_${dateStr}.pdf`, pdfChunks, 'application/pdf');
        toastr.success(`已导出手机版 PDF（共 ${pageDataList.length} 页）`);
    } catch (err) {
        console.error('[PrettyChatExport] PDF export failed:', err);
        toastr.error(`导出 PDF 失败：${err?.message || err}`);
    }
}
