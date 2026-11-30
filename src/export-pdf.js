import { settings } from './settings.js';
import { escapeHtml, escapeAttr, downloadFile } from './utils.js';
import { buildPdfFontConfigAsync } from './fonts.js';
import {
    HTML_THEME_PRESETS,
    normalizeHtmlThemeId,
    detectTavernThemeColors,
    buildHtmlThemeCssRule,
} from './themes.js';
import { scanChatState, parseMessage, formatContentWithWidgets } from './rules.js';
import { getExportLayers, buildRangeLabel } from './range.js';
import { resolveAvatarUrlForMessage, fetchAvatarDataUrl } from './export-html.js';

const MOBILE_PDF_WIDTH_PX = 375;
const MOBILE_PDF_PAGE_HEIGHT_PX = 667;
const MOBILE_PDF_PAD_X = 20;
const MOBILE_PDF_PAD_TOP = 30;
const MOBILE_PDF_PAD_BOTTOM = 28;
const MOBILE_PDF_FOOTER_H = 26;
const PX_TO_PT = 72 / 96; // 1px = 0.75pt (375px -> 281.25pt, 667px -> 500.25pt)
const RENDER_SCALE = 2;   // 2x Retina rendering for crisp mobile display
const JPEG_QUALITY = 0.88;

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

/**
 * Assemble a native multi-page PDF binary with embedded JPEG page canvases
 * and clickable internal Link annotations (/Subtype /Link /Dest).
 */
function buildPdfBinaryFromPages(pages, anchorTargetMap) {
    // Object numbering layout:
    // 1: Catalog
    // 2: Pages
    // For each page i (0..N-1):
    //   pageObjId, imgObjId, contentObjId, ...annotObjIds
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

    // PDF Header with binary marker
    pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    // 1: Catalog
    beginObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>');
    endObj();

    // 2: Pages root
    const kidsRefs = pageRecords.map(r => `${r.pageObjId} 0 R`).join(' ');
    beginObj(2);
    pushStr(`<< /Type /Pages /Count ${pageRecords.length} /Kids [ ${kidsRefs} ] >>`);
    endObj();

    // Each page + image XObject + content stream + link annotations
    for (const rec of pageRecords) {
        const wPt = (rec.widthPx * PX_TO_PT).toFixed(2);
        const hPt = (rec.heightPx * PX_TO_PT).toFixed(2);
        const annotsPart = rec.annotIds.length > 0
            ? ` /Annots [ ${rec.annotIds.map(id => `${id} 0 R`).join(' ')} ]`
            : '';

        // Page dictionary
        beginObj(rec.pageObjId);
        pushStr(
            `<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ${wPt} ${hPt} ]` +
            ` /Resources << /XObject << /Im0 ${rec.imgObjId} 0 R >> >>` +
            ` /Contents ${rec.contentObjId} 0 R${annotsPart} >>`
        );
        endObj();

        // Image XObject (DCTDecode JPEG)
        beginObj(rec.imgObjId);
        pushStr(
            `<< /Type /XObject /Subtype /Image /Width ${rec.canvasWidth} /Height ${rec.canvasHeight}` +
            ` /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${rec.jpegBytes.byteLength} >>\nstream\n`
        );
        pushBytes(rec.jpegBytes);
        pushStr('\nendstream');
        endObj();

        // Content stream drawing the page image full bleed
        const contentStr = `q\n${wPt} 0 0 ${hPt} 0 0 cm\n/Im0 Do\nQ`;
        const contentBytes = asciiBytes(contentStr);
        beginObj(rec.contentObjId);
        pushStr(`<< /Length ${contentBytes.byteLength} >>\nstream\n`);
        pushBytes(contentBytes);
        pushStr('\nendstream');
        endObj();

        // Link annotations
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

    // Cross-reference table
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
 * Wait for all widget iframes inside container to finish loading and resize to their natural height.
 */
async function settleWidgetFrames(container) {
    const frames = Array.from(container.querySelectorAll('.pce-widget-frame'));
    if (frames.length === 0) return;

    await Promise.all(frames.map(f => new Promise(resolve => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            try {
                const doc = f.contentWindow?.document;
                if (doc && doc.body) {
                    let h = 0;
                    for (const ch of doc.body.children) {
                        const r = ch.getBoundingClientRect();
                        if (r.height > 0 && r.bottom > h) h = r.bottom;
                    }
                    if (h <= 10) h = doc.body.scrollHeight || doc.body.offsetHeight || 0;
                    h = Math.ceil(h);
                    if (h > 10) {
                        f.style.height = (h + 6) + 'px';
                    }
                }
            } catch {}
            resolve();
        };
        f.addEventListener('load', () => setTimeout(finish, 120), { once: true });
        if (f.contentWindow?.document?.readyState === 'complete') {
            setTimeout(finish, 120);
        }
        setTimeout(finish, 900);
    })));
}

let html2CanvasPromise = null;
async function loadHtml2Canvas() {
    if (typeof window.html2canvas === 'function') return window.html2canvas;
    if (html2CanvasPromise) return html2CanvasPromise;

    const cdnUrls = [
        'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
        'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js',
        'https://unpkg.com/html2canvas@1.4.1/dist/html2canvas.min.js'
    ];

    html2CanvasPromise = (async () => {
        for (const url of cdnUrls) {
            try {
                await new Promise((resolve, reject) => {
                    const s = document.createElement('script');
                    s.src = url;
                    s.async = true;
                    s.onload = resolve;
                    s.onerror = reject;
                    document.head.appendChild(s);
                });
                if (typeof window.html2canvas === 'function') {
                    return window.html2canvas;
                }
            } catch {}
        }
        html2CanvasPromise = null;
        throw new Error('无法加载 PDF 渲染组件 (html2canvas)，请检查网络连接');
    })();

    return html2CanvasPromise;
}

/**
 * Inline iframe[srcdoc] widget content before html2canvas snapshot so widgets render reliably.
 */
async function inlineWidgetIframesForCapture(rootEl, html2canvasFn) {
    const frames = Array.from(rootEl.querySelectorAll('.pce-widget-frame'));
    for (const f of frames) {
        try {
            const doc = f.contentWindow?.document;
            if (!doc || !doc.body) continue;
            const rect = f.getBoundingClientRect();
            const w = Math.max(100, Math.round(rect.width || MOBILE_PDF_WIDTH_PX - 40));
            const h = Math.max(24, Math.round(rect.height || 42));
            const widgetCanvas = await html2canvasFn(doc.documentElement, {
                backgroundColor: null,
                scale: RENDER_SCALE,
                width: w,
                height: h,
                windowWidth: w,
                windowHeight: h,
                useCORS: true,
                logging: false
            });
            const img = document.createElement('img');
            img.src = widgetCanvas.toDataURL('image/png');
            img.style.width = w + 'px';
            img.style.height = h + 'px';
            img.style.display = 'block';
            img.style.border = 'none';
            f.replaceWith(img);
        } catch {}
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

    const dateStr = new Date().toISOString().slice(0, 10);
    const { bodyFontFamily, importedCss } = await buildPdfFontConfigAsync();
    const safeImportedCss = importedCss ? importedCss.replace(/<\/style>/gi, '') : '';
    const avatarCache = new Map();

    let exportedMsgCount = 0;
    let appendixSeq = 0;
    const appendixNotes = [];
    const renderedTurns = [];

    for (const layer of selectedLayers) {
        const turnLabel = layer.isOpening ? '开场白' : `第 ${layer.layerNum} 层`;
        const msgBlocks = [];
        const previewSnippets = [];

        for (const m of layer.messages) {
            const isUser = Boolean(m.is_user);
            const sender = escapeHtml(m.name || (isUser ? name1 : name2));
            const { cleanText, collapsedBlocks, widgets } = parseMessage(m.mes, false, scanState);
            const contentHtml = formatContentWithWidgets(cleanText, widgets);

            const hasCollapsed = collapsedBlocks.length > 0 && collapseMode !== 'hide';
            if (!hasCollapsed && !contentHtml) continue;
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

            let avatarHtml = '';
            if (showAvatar) {
                const avatarUrl = resolveAvatarUrlForMessage(m, ctx);
                const dataUrl = await fetchAvatarDataUrl(avatarUrl, avatarCache);
                if (dataUrl) {
                    avatarHtml = `<img class="role-avatar" src="${escapeAttr(dataUrl)}" alt="${sender}">`;
                }
            }

            let inlineCollapsedHtml = '';
            let roleTailRefsHtml = '';

            if (collapsedBlocks.length > 0) {
                if (collapseMode === 'inline') {
                    inlineCollapsedHtml = collapsedBlocks.map(b => `
                        <div class="pdf-fold-inline">
                            <div class="pdf-fold-inline-title">${b.title}</div>
                            <div class="pdf-fold-inline-body">${b.content}</div>
                        </div>`).join('');
                } else if (collapseMode === 'appendix') {
                    const refLinks = collapsedBlocks.map(b => {
                        appendixSeq += 1;
                        const noteId = `pdf-note-${appendixSeq}`;
                        const backAnchorId = `pdf-layer-${layer.layerNum}`;
                        const shortTitle = String(b.title || '折叠').replace(/^(?:折叠|正则折叠|正则剥离)[：:\s]*/i, '').trim() || '折叠';
                        appendixNotes.push({
                            seq: appendixSeq,
                            noteId,
                            backAnchorId,
                            layerLabel: turnLabel,
                            title: b.title,
                            content: b.content
                        });
                        return `<a class="pdf-fold-ref" data-pdf-link="${escapeAttr(noteId)}" href="#${escapeAttr(noteId)}">折叠: ${escapeHtml(shortTitle)} [${appendixSeq}]</a>`;
                    });
                    roleTailRefsHtml = `<span class="pdf-fold-ref-group">${refLinks.join(' ')}</span>`;
                }
            }

            msgBlocks.push({
                isUser,
                html: `
                <article class="msg ${isUser ? 'user' : 'char'}">
                    <div class="role">${avatarHtml}<span>${sender}</span>${roleTailRefsHtml}</div>
                    ${inlineCollapsedHtml}
                    ${contentHtml ? `<div class="content">${contentHtml}</div>` : ''}
                </article>`
            });
        }

        if (msgBlocks.length > 0) {
            let dividerHtml = '';
            if (dividerMode === 'layer') {
                dividerHtml = `<div class="turn-divider"><span>${escapeHtml(turnLabel)}</span></div>`;
            } else if (dividerMode === 'number') {
                const numText = String(layer.layerNum).padStart(2, '0');
                dividerHtml = `<div class="turn-divider"><span>${escapeHtml(numText)}</span></div>`;
            } else if (dividerMode === 'line') {
                dividerHtml = '<div class="turn-divider turn-divider-plain"></div>';
            }
            const joinedPreview = previewSnippets.join(' ').trim();
            const turnPreview = joinedPreview
                ? (joinedPreview.length > 48 ? joinedPreview.slice(0, 48) + '…' : joinedPreview)
                : '…';

            renderedTurns.push({
                layerNum: layer.layerNum,
                isOpening: layer.isOpening,
                label: turnLabel,
                preview: turnPreview,
                dividerHtml,
                msgBlocks
            });
        }
    }

    if (renderedTurns.length === 0) {
        toastr.warning('过滤后没有可导出的内容');
        return;
    }

    const toast = toastr.info('正在排版并生成手机版 PDF，请稍候…', '', { timeOut: 0, extendedTimeOut: 0 });

    try {
        const html2canvas = await loadHtml2Canvas();

        const rangeText = buildRangeLabel(selectedLayers);
        const baseCss = `
${safeImportedCss ? safeImportedCss + '\n' : ''}
${buildHtmlThemeCssRule('.pce-pdf-root', themeVars)}
.pce-pdf-root {
    width: ${MOBILE_PDF_WIDTH_PX}px;
    background: var(--bg);
    color: var(--text);
    font-family: ${bodyFontFamily};
    line-height: 1.78;
    font-size: 16px;
    box-sizing: border-box;
    -webkit-font-smoothing: antialiased;
}
.pce-pdf-root * { box-sizing: border-box; }
.pce-pdf-page {
    width: ${MOBILE_PDF_WIDTH_PX}px;
    background: var(--bg);
    color: var(--text);
    padding: ${MOBILE_PDF_PAD_TOP}px ${MOBILE_PDF_PAD_X}px ${MOBILE_PDF_PAD_BOTTOM}px;
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
}
.pce-pdf-page.is-paged {
    min-height: ${MOBILE_PDF_PAGE_HEIGHT_PX}px;
}
.pce-pdf-header {
    border-bottom: 1px solid var(--accent, var(--text));
    padding-bottom: 14px;
    margin-bottom: 24px;
}
.pce-pdf-header h1 {
    margin: 0 0 6px;
    font-size: 23px;
    font-weight: normal;
    line-height: 1.3;
    color: var(--text);
}
.pce-pdf-meta {
    font-size: 12px;
    color: var(--muted);
    font-family: sans-serif;
}
.toc-section-label {
    font-family: sans-serif;
    font-size: 11px;
    letter-spacing: 0.08em;
    color: var(--muted);
    margin-bottom: 10px;
}
.toc-range-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    padding-bottom: 14px;
    margin-bottom: 14px;
    border-bottom: 1px solid var(--border);
    font-family: sans-serif;
    font-size: 12.5px;
}
.toc-range-link {
    color: var(--text);
    text-decoration: none;
}
.toc-row {
    display: block;
    padding: 8px 0;
    border-bottom: 1px dashed var(--border);
    text-decoration: none;
    color: var(--text);
}
.toc-row:last-child { border-bottom: none; }
.toc-row-top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    font-family: sans-serif;
    font-size: 13px;
}
.toc-row-preview {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-top: 2px;
    opacity: 0.88;
}
.turn-divider {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 16px;
    color: var(--muted);
    font-size: 11px;
    font-family: sans-serif;
    letter-spacing: 0.08em;
}
.turn-divider::before {
    content: "";
    flex: 1;
    height: 1px;
    background: linear-gradient(to right, transparent, var(--border) 35%, var(--border));
}
.turn-divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background: linear-gradient(to left, transparent, var(--border) 35%, var(--border));
}
.turn-divider.turn-divider-plain { gap: 0; }
.turn-divider.turn-divider-plain::before {
    background: linear-gradient(to right, transparent, var(--border) 15%, var(--border) 85%, transparent);
}
.turn-divider.turn-divider-plain::after { display: none; }
.pce-block + .pce-block.is-turn-start { margin-top: 24px; }
.msg { margin-bottom: 20px; }
.msg:last-child { margin-bottom: 0; }
.msg.user {
    background: var(--user-bg);
    padding: 15px 18px;
    border-radius: 5px;
}
.role {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    letter-spacing: 0.08em;
    color: var(--muted);
    margin-bottom: 8px;
    font-family: sans-serif;
    font-weight: 600;
    flex-wrap: wrap;
}
.role-avatar {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    object-fit: cover;
    border: 1px solid var(--border);
    flex-shrink: 0;
}
.pdf-fold-ref-group {
    margin-left: auto;
    display: inline-flex;
    flex-wrap: wrap;
    gap: 8px;
}
.pdf-fold-ref {
    font-size: 11px;
    font-weight: normal;
    letter-spacing: 0.02em;
    color: var(--muted);
    text-decoration: none;
    border-bottom: 1px dotted var(--border);
    line-height: 1.2;
}
.pdf-fold-inline {
    margin: 6px 0 14px;
    padding-left: 11px;
    border-left: 1.5px solid var(--border);
    font-size: 12.5px;
    line-height: 1.6;
    color: var(--muted);
    font-family: sans-serif;
}
.pdf-fold-inline-title {
    font-size: 11px;
    letter-spacing: 0.04em;
    opacity: 0.8;
    margin-bottom: 2px;
}
.pdf-fold-inline-body {
    white-space: pre-wrap;
    word-break: break-word;
}
.content p { margin: 0 0 1em; }
.content p:last-child { margin-bottom: 0; }
.content em { color: var(--em, inherit); }
.content .quote { color: var(--quote, var(--accent, inherit)); }
.widget-box { margin: 10px 0; width: 100%; }
.pce-widget-frame { width: 100%; height: 42px; border: none; display: block; background: transparent; }
.pdf-note-item {
    margin-bottom: 18px;
    font-family: sans-serif;
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.65;
}
.pdf-note-item:last-child { margin-bottom: 0; }
.pdf-note-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    margin-bottom: 4px;
}
.pdf-note-title {
    color: var(--text);
    font-weight: 600;
}
.pdf-note-back {
    color: var(--muted);
    text-decoration: none;
    font-size: 11px;
    flex-shrink: 0;
}
.pdf-note-body {
    padding-left: 10px;
    border-left: 1.5px solid var(--border);
    white-space: pre-wrap;
    word-break: break-word;
}
.pdf-footer {
    margin-top: 22px;
    padding-top: 8px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-family: sans-serif;
    font-size: 11px;
    color: var(--muted);
    opacity: 0.72;
}
.pdf-footer a {
    color: var(--muted);
    text-decoration: none;
}
`;

        // Create hidden staging container at exact 375px width
        const stage = document.createElement('div');
        stage.style.position = 'fixed';
        stage.style.left = '-9999px';
        stage.style.top = '0';
        stage.style.width = `${MOBILE_PDF_WIDTH_PX}px`;
        stage.style.zIndex = '-1';
        stage.style.pointerEvents = 'none';
        stage.innerHTML = `<style>${baseCss}</style><div class="pce-pdf-root" id="pce-pdf-stage-root"></div>`;
        document.body.appendChild(stage);
        const stageRoot = stage.querySelector('#pce-pdf-stage-root');

        const headerHtml = `
        <header class="pce-pdf-header" id="pdf-top">
            <h1>${escapeHtml(name2)}</h1>
            <div class="pce-pdf-meta">存档日期：${dateStr} · ${escapeHtml(rangeText)} · 共 ${exportedMsgCount} 条记录</div>
        </header>`;

        // Build TOC range buckets
        const tocBuckets = [];
        const openingTurn = renderedTurns.find(t => t.isOpening);
        if (openingTurn) {
            tocBuckets.push({
                targetId: `pdf-layer-${openingTurn.layerNum}`,
                label: '开场白'
            });
        }
        const roundTurns = renderedTurns.filter(t => !t.isOpening);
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

        const pageDomList = [];

        if (pageStructure === 'continuous') {
            // Dynamic height per page (Page 1: Header + TOC if enabled; then one dynamic page per turn; then Appendix page if any)
            if (showToc) {
                const rangeLinksHtml = tocBuckets.map(b =>
                    `<a class="toc-range-link" data-pdf-link="${escapeAttr(b.targetId)}" href="#${escapeAttr(b.targetId)}">${escapeHtml(b.label)}</a>`
                ).join('');
                const rowsHtml = renderedTurns.map((t, idx) => `
                    <a class="toc-row" data-pdf-link="pdf-layer-${t.layerNum}" href="#pdf-layer-${t.layerNum}">
                        <div class="toc-row-top">
                            <span>${escapeHtml(t.label)}</span>
                            <span style="color:var(--muted);font-size:11px;">${String(idx + 2).padStart(2, '0')}</span>
                        </div>
                        <div class="toc-row-preview">${escapeHtml(t.preview)}</div>
                    </a>`).join('');
                const appendixRowHtml = appendixNotes.length > 0 ? `
                    <a class="toc-row" data-pdf-link="pdf-appendix-top" href="#pdf-appendix-top">
                        <div class="toc-row-top">
                            <span style="color:var(--muted);">附：折叠内容尾注（${appendixNotes.length} 处）</span>
                            <span style="color:var(--muted);font-size:11px;">${String(renderedTurns.length + 2).padStart(2, '0')}</span>
                        </div>
                    </a>` : '';

                const tocPageEl = document.createElement('section');
                tocPageEl.className = 'pce-pdf-page';
                tocPageEl.innerHTML = `
                    <div id="pdf-toc">
                        ${headerHtml}
                        <div class="toc-section-label">目录</div>
                        <div class="toc-range-bar">${rangeLinksHtml}</div>
                        <div>${rowsHtml}${appendixRowHtml}</div>
                    </div>`;
                stageRoot.appendChild(tocPageEl);
                pageDomList.push(tocPageEl);
            }

            renderedTurns.forEach((turn, idx) => {
                const pageEl = document.createElement('section');
                pageEl.className = 'pce-pdf-page';
                const topHeader = (!showToc && idx === 0) ? headerHtml : '';
                const msgsHtml = turn.msgBlocks.map(m => m.html).join('\n');
                const footerHtml = showToc
                    ? `<div class="pdf-footer"><a data-pdf-link="pdf-toc" href="#pdf-toc">↑ 目录</a><span>${idx + 2}</span></div>`
                    : '';
                pageEl.innerHTML = `
                    <div id="pdf-layer-${turn.layerNum}">
                        ${topHeader}
                        ${turn.dividerHtml}
                        ${msgsHtml}
                    </div>
                    ${footerHtml}`;
                stageRoot.appendChild(pageEl);
                pageDomList.push(pageEl);
            });

            if (appendixNotes.length > 0) {
                const notesHtml = appendixNotes.map(n => `
                    <div class="pdf-note-item" id="${escapeAttr(n.noteId)}">
                        <div class="pdf-note-head">
                            <span class="pdf-note-title">[${n.seq}] ${escapeHtml(n.layerLabel)} · ${n.title}</span>
                            <a class="pdf-note-back" data-pdf-link="${escapeAttr(n.backAnchorId)}" href="#${escapeAttr(n.backAnchorId)}">↩ 返回正文</a>
                        </div>
                        <div class="pdf-note-body">${n.content}</div>
                    </div>`).join('');
                const footerHtml = showToc
                    ? `<div class="pdf-footer"><a data-pdf-link="pdf-toc" href="#pdf-toc">↑ 目录</a><span>${pageDomList.length + 1}</span></div>`
                    : '';
                const appPageEl = document.createElement('section');
                appPageEl.className = 'pce-pdf-page';
                appPageEl.innerHTML = `
                    <div id="pdf-appendix-top">
                        <div class="turn-divider"><span>折叠内容尾注</span></div>
                        ${notesHtml}
                    </div>
                    ${footerHtml}`;
                stageRoot.appendChild(appPageEl);
                pageDomList.push(appPageEl);
            }

            await settleWidgetFrames(stageRoot);
            if (document.fonts && document.fonts.ready) {
                try { await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))]); } catch {}
            }
            await inlineWidgetIframesForCapture(stageRoot, html2canvas);
        } else {
            // Paged 9:16 mobile portrait mode: measure blocks and pack into 375x667 pages
            const measureArea = document.createElement('div');
            measureArea.style.padding = `0 ${MOBILE_PDF_PAD_X}px`;
            stageRoot.appendChild(measureArea);

            // Build atomic content blocks for body pages
            const bodyBlocks = [];
            if (!showToc) {
                const hWrap = document.createElement('div');
                hWrap.className = 'pce-block';
                hWrap.innerHTML = headerHtml;
                measureArea.appendChild(hWrap);
                bodyBlocks.push({ el: hWrap, isTurnStart: false });
            }

            renderedTurns.forEach(turn => {
                turn.msgBlocks.forEach((m, mIdx) => {
                    const bWrap = document.createElement('div');
                    bWrap.className = 'pce-block' + (mIdx === 0 ? ' is-turn-start' : '');
                    if (mIdx === 0) {
                        bWrap.id = `pdf-layer-${turn.layerNum}`;
                        bWrap.innerHTML = `${turn.dividerHtml}${m.html}`;
                    } else {
                        bWrap.innerHTML = m.html;
                    }
                    measureArea.appendChild(bWrap);
                    bodyBlocks.push({
                        el: bWrap,
                        layerNum: mIdx === 0 ? turn.layerNum : null,
                        isTurnStart: mIdx === 0
                    });
                });
            });

            const appendixBlockEls = [];
            if (appendixNotes.length > 0) {
                appendixNotes.forEach((n, nIdx) => {
                    const nWrap = document.createElement('div');
                    nWrap.className = 'pce-block';
                    if (nIdx === 0) {
                        nWrap.id = 'pdf-appendix-top';
                        nWrap.innerHTML = `
                            <div class="turn-divider"><span>折叠内容尾注</span></div>
                            <div class="pdf-note-item" id="${escapeAttr(n.noteId)}">
                                <div class="pdf-note-head">
                                    <span class="pdf-note-title">[${n.seq}] ${escapeHtml(n.layerLabel)} · ${n.title}</span>
                                    <a class="pdf-note-back" data-pdf-link="${escapeAttr(n.backAnchorId)}" href="#${escapeAttr(n.backAnchorId)}">↩ 返回正文</a>
                                </div>
                                <div class="pdf-note-body">${n.content}</div>
                            </div>`;
                    } else {
                        nWrap.innerHTML = `
                            <div class="pdf-note-item" id="${escapeAttr(n.noteId)}">
                                <div class="pdf-note-head">
                                    <span class="pdf-note-title">[${n.seq}] ${escapeHtml(n.layerLabel)} · ${n.title}</span>
                                    <a class="pdf-note-back" data-pdf-link="${escapeAttr(n.backAnchorId)}" href="#${escapeAttr(n.backAnchorId)}">↩ 返回正文</a>
                                </div>
                                <div class="pdf-note-body">${n.content}</div>
                            </div>`;
                    }
                    measureArea.appendChild(nWrap);
                    appendixBlockEls.push(nWrap);
                });
            }

            await settleWidgetFrames(measureArea);
            if (document.fonts && document.fonts.ready) {
                try { await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))]); } catch {}
            }
            await inlineWidgetIframesForCapture(measureArea, html2canvas);

            const maxContentH = MOBILE_PDF_PAGE_HEIGHT_PX - MOBILE_PDF_PAD_TOP - MOBILE_PDF_PAD_BOTTOM - MOBILE_PDF_FOOTER_H;

            // Pack body blocks into pages
            const packedBodyPages = [];
            let curPageBlocks = [];
            let curH = 0;

            for (const item of bodyBlocks) {
                const h = Math.ceil(item.el.getBoundingClientRect().height);
                const gap = (curPageBlocks.length > 0 && item.isTurnStart) ? 24 : (curPageBlocks.length > 0 ? 18 : 0);
                if (curPageBlocks.length > 0 && curH + gap + h > maxContentH) {
                    packedBodyPages.push(curPageBlocks);
                    curPageBlocks = [item];
                    curH = h;
                } else {
                    curPageBlocks.push(item);
                    curH += gap + h;
                }
            }
            if (curPageBlocks.length > 0) {
                packedBodyPages.push(curPageBlocks);
            }

            // Pack appendix blocks into pages
            const packedAppendixPages = [];
            let curAppBlocks = [];
            let curAppH = 0;
            for (const el of appendixBlockEls) {
                const h = Math.ceil(el.getBoundingClientRect().height);
                const gap = curAppBlocks.length > 0 ? 14 : 0;
                if (curAppBlocks.length > 0 && curAppH + gap + h > maxContentH) {
                    packedAppendixPages.push(curAppBlocks);
                    curAppBlocks = [el];
                    curAppH = h;
                } else {
                    curAppBlocks.push(el);
                    curAppH += gap + h;
                }
            }
            if (curAppBlocks.length > 0) {
                packedAppendixPages.push(curAppBlocks);
            }

            // Calculate how many TOC pages we need if showToc is enabled
            let tocPagesCount = 0;
            let tocRowChunks = [];
            if (showToc) {
                // First TOC page fits ~7 rows after header + range bar; subsequent TOC pages fit ~11 rows
                const allTocRows = renderedTurns.map(t => ({
                    type: 'turn',
                    layerNum: t.layerNum,
                    label: t.label,
                    preview: t.preview
                }));
                if (appendixNotes.length > 0) {
                    allTocRows.push({
                        type: 'appendix',
                        count: appendixNotes.length
                    });
                }
                const firstCap = 7;
                const nextCap = 11;
                if (allTocRows.length <= firstCap) {
                    tocRowChunks.push(allTocRows);
                } else {
                    tocRowChunks.push(allTocRows.slice(0, firstCap));
                    for (let i = firstCap; i < allTocRows.length; i += nextCap) {
                        tocRowChunks.push(allTocRows.slice(i, i + nextCap));
                    }
                }
                tocPagesCount = tocRowChunks.length;
            }

            // Map each layerNum to its 1-based page number
            const layerPageNumMap = new Map();
            packedBodyPages.forEach((blocks, pIdx) => {
                const pageNum = tocPagesCount + pIdx + 1;
                blocks.forEach(b => {
                    if (b.layerNum !== null && b.layerNum !== undefined) {
                        layerPageNumMap.set(b.layerNum, pageNum);
                    }
                });
            });
            const appendixStartPageNum = tocPagesCount + packedBodyPages.length + 1;

            // Clear stageRoot and assemble final paged DOM sections
            stageRoot.innerHTML = '';

            if (showToc) {
                const rangeLinksHtml = tocBuckets.map(b =>
                    `<a class="toc-range-link" data-pdf-link="${escapeAttr(b.targetId)}" href="#${escapeAttr(b.targetId)}">${escapeHtml(b.label)}</a>`
                ).join('');

                tocRowChunks.forEach((chunk, cIdx) => {
                    const rowsHtml = chunk.map(row => {
                        if (row.type === 'appendix') {
                            return `
                            <a class="toc-row" data-pdf-link="pdf-appendix-top" href="#pdf-appendix-top">
                                <div class="toc-row-top">
                                    <span style="color:var(--muted);">附：折叠内容尾注（${row.count} 处）</span>
                                    <span style="color:var(--muted);font-size:11px;">${String(appendixStartPageNum).padStart(2, '0')}</span>
                                </div>
                            </a>`;
                        }
                        const pNum = layerPageNumMap.get(row.layerNum) || (tocPagesCount + 1);
                        return `
                        <a class="toc-row" data-pdf-link="pdf-layer-${row.layerNum}" href="#pdf-layer-${row.layerNum}">
                            <div class="toc-row-top">
                                <span>${escapeHtml(row.label)}</span>
                                <span style="color:var(--muted);font-size:11px;">${String(pNum).padStart(2, '0')}</span>
                            </div>
                            <div class="toc-row-preview">${escapeHtml(row.preview)}</div>
                        </a>`;
                    }).join('');

                    const tocPageEl = document.createElement('section');
                    tocPageEl.className = 'pce-pdf-page is-paged';
                    tocPageEl.innerHTML = `
                        <div ${cIdx === 0 ? 'id="pdf-toc"' : ''}>
                            ${cIdx === 0 ? headerHtml : '<div class="toc-section-label">目录（续）</div>'}
                            ${cIdx === 0 ? `<div class="toc-section-label">目录</div><div class="toc-range-bar">${rangeLinksHtml}</div>` : ''}
                            <div>${rowsHtml}</div>
                        </div>
                        <div class="pdf-footer"><span></span><span>${cIdx + 1}</span></div>`;
                    stageRoot.appendChild(tocPageEl);
                    pageDomList.push(tocPageEl);
                });
            }

            packedBodyPages.forEach((blocks, pIdx) => {
                const pageNum = tocPagesCount + pIdx + 1;
                const pageEl = document.createElement('section');
                pageEl.className = 'pce-pdf-page is-paged';
                const bodyWrap = document.createElement('div');
                blocks.forEach((b, bIdx) => {
                    if (bIdx === 0) {
                        b.el.classList.remove('is-turn-start');
                    }
                    bodyWrap.appendChild(b.el);
                });
                const footerEl = document.createElement('div');
                footerEl.className = 'pdf-footer';
                footerEl.innerHTML = `${showToc ? '<a data-pdf-link="pdf-toc" href="#pdf-toc">↑ 目录</a>' : '<span></span>'}<span>${pageNum}</span>`;
                pageEl.appendChild(bodyWrap);
                pageEl.appendChild(footerEl);
                stageRoot.appendChild(pageEl);
                pageDomList.push(pageEl);
            });

            packedAppendixPages.forEach((els, aIdx) => {
                const pageNum = appendixStartPageNum + aIdx;
                const pageEl = document.createElement('section');
                pageEl.className = 'pce-pdf-page is-paged';
                const bodyWrap = document.createElement('div');
                els.forEach(el => bodyWrap.appendChild(el));
                const footerEl = document.createElement('div');
                footerEl.className = 'pdf-footer';
                footerEl.innerHTML = `${showToc ? '<a data-pdf-link="pdf-toc" href="#pdf-toc">↑ 目录</a>' : '<span></span>'}<span>${pageNum}</span>`;
                pageEl.appendChild(bodyWrap);
                pageEl.appendChild(footerEl);
                stageRoot.appendChild(pageEl);
                pageDomList.push(pageEl);
            });
        }

        // Collect anchor targets and clickable links on each page, then rasterize each page
        const anchorTargetMap = new Map();
        const pageDataList = [];

        for (let i = 0; i < pageDomList.length; i++) {
            const pageEl = pageDomList[i];
            const pageRect = pageEl.getBoundingClientRect();
            const widthPx = Math.round(pageRect.width) || MOBILE_PDF_WIDTH_PX;
            const heightPx = Math.max(200, Math.round(pageRect.height));

            // Record any anchor IDs inside this page
            pageEl.querySelectorAll('[id]').forEach(anchorEl => {
                const id = anchorEl.getAttribute('id');
                if (id && !anchorTargetMap.has(id)) {
                    const r = anchorEl.getBoundingClientRect();
                    anchorTargetMap.set(id, {
                        pageIndex: i,
                        yPx: Math.max(0, r.top - pageRect.top)
                    });
                }
            });

            // Record clickable internal links inside this page
            const links = [];
            pageEl.querySelectorAll('[data-pdf-link]').forEach(linkEl => {
                const targetId = linkEl.getAttribute('data-pdf-link');
                if (!targetId) return;
                const r = linkEl.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) return;
                links.push({
                    targetId,
                    x: Math.max(0, r.left - pageRect.left - 3),
                    y: Math.max(0, r.top - pageRect.top - 3),
                    w: r.width + 6,
                    h: r.height + 6
                });
            });

            // Rasterize page
            const canvas = await html2canvas(pageEl, {
                backgroundColor: themeVars.bg,
                scale: RENDER_SCALE,
                width: widthPx,
                height: heightPx,
                windowWidth: widthPx,
                windowHeight: heightPx,
                useCORS: true,
                logging: false
            });

            const jpegDataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
            const jpegBytes = dataUrlToUint8Array(jpegDataUrl);

            pageDataList.push({
                widthPx,
                heightPx,
                canvasWidth: canvas.width,
                canvasHeight: canvas.height,
                jpegBytes,
                links
            });
        }

        document.body.removeChild(stage);

        const pdfChunks = buildPdfBinaryFromPages(pageDataList, anchorTargetMap);
        downloadFile(`${name2}_${dateStr}.pdf`, pdfChunks, 'application/pdf');
        if (toast) toastr.clear(toast);
        toastr.success(`已导出手机版 PDF（共 ${pageDataList.length} 页）`);
    } catch (err) {
        if (toast) toastr.clear(toast);
        const orphan = document.getElementById('pce-pdf-stage-root')?.parentElement;
        if (orphan && orphan.parentNode) orphan.parentNode.removeChild(orphan);
        console.error('[PrettyChatExport] PDF export failed:', err);
        toastr.error(`导出 PDF 失败：${err?.message || err}`);
    }
}
