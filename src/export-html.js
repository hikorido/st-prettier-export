import { settings, syncPresetConfigs } from './settings.js';
import { escapeHtml, escapeAttr, downloadFile } from './utils.js';
import { buildHtmlFontConfigAsync } from './fonts.js';
import {
    HTML_THEME_PRESETS,
    normalizeHtmlThemeId,
    normalizeDotRailMinWidth,
    detectTavernThemeColors,
    buildHtmlThemeCssRule,
} from './themes.js';
import { scanChatState, parseMessage, formatContentWithWidgets } from './rules.js';
import { syncExportRangeWithChat, getExportLayers, getLayerPreviewText, buildRangeLabel } from './range.js';

export function resolveAvatarUrlForMessage(m, ctx) {
    if (!m) return '';
    if (m.force_avatar) return String(m.force_avatar).trim();

    const isUser = Boolean(m.is_user);
    const thumb = typeof ctx?.getThumbnailUrl === 'function' ? ctx.getThumbnailUrl.bind(ctx) : null;

    if (isUser) {
        const persona = ctx?.chatMetadata?.persona;
        if (persona) {
            return thumb ? thumb('persona', persona) : `User Avatars/${encodeURIComponent(persona)}`;
        }
        const selectedUserImg = document.querySelector('#user_avatar_block .avatar-container.selected img')?.getAttribute('src');
        if (selectedUserImg) return selectedUserImg;
        const chatUserImg = document.querySelector('#chat .mes[is_user="true"] .avatar img')?.getAttribute('src');
        return chatUserImg || '';
    }

    if (m.original_avatar) {
        return thumb ? thumb('avatar', m.original_avatar) : `characters/${encodeURIComponent(m.original_avatar)}`;
    }
    if (ctx?.groupId && m.name && Array.isArray(ctx?.characters)) {
        const matched = ctx.characters.find(c => c?.name === m.name && c?.avatar && c.avatar !== 'none');
        if (matched) {
            return thumb ? thumb('avatar', matched.avatar) : `characters/${encodeURIComponent(matched.avatar)}`;
        }
    }
    const charIdx = ctx?.characterId;
    const activeChar = charIdx !== undefined && charIdx !== null ? ctx?.characters?.[Number(charIdx)] : null;
    if (activeChar?.avatar && activeChar.avatar !== 'none') {
        return thumb ? thumb('avatar', activeChar.avatar) : `characters/${encodeURIComponent(activeChar.avatar)}`;
    }
    return document.querySelector('#chat .mes[is_user="false"] .avatar img')?.getAttribute('src') || '';
}

export async function fetchAvatarDataUrl(url, cache) {
    const cleanUrl = String(url || '').trim();
    if (!cleanUrl) return '';
    if (/^data:image\//i.test(cleanUrl)) return cleanUrl;
    if (cache.has(cleanUrl)) return cache.get(cleanUrl);

    let result = '';
    try {
        const resp = await fetch(cleanUrl, { credentials: 'same-origin' });
        if (resp.ok) {
            const blob = await resp.blob();
            if (blob && blob.size > 0) {
                result = await new Promise(resolve => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result || ''));
                    reader.onerror = () => resolve('');
                    reader.readAsDataURL(blob);
                });
            }
        }
    } catch (e) {}

    cache.set(cleanUrl, result);
    return result;
}

function buildTurnPreview(snippets, fallback) {
    const text = snippets.join(' ');
    return text.length > 90 ? text.slice(0, 90) + '…' : (text || fallback);
}

export async function exportAsHtml() {
    const ctx = SillyTavern.getContext();
    const { chat, name1, name2 } = ctx;
    if (!chat || chat.length === 0) {
        toastr.warning('当前没有可导出的聊天记录');
        return;
    }
    const scanState = scanChatState();
    const { selectedLayers, includeUser } = getExportLayers(scanState);
    if (selectedLayers.length === 0) {
        toastr.warning('所选层数范围内没有可导出的消息');
        return;
    }
    const dateStr = new Date().toISOString().slice(0, 10);
    let exportedMsgCount = 0;
    const renderedTurns = [];

    const showToc = settings.htmlShowToc !== false;
    const enableDotRail = settings.htmlEnableDotRail !== false;
    const dotRailMinWidth = normalizeDotRailMinWidth(settings.htmlDotRailMinWidth);
    const dividerMode = ['layer', 'number', 'line', 'none'].includes(settings.htmlLayerDividerMode)
        ? settings.htmlLayerDividerMode
        : (settings.htmlShowLayerDivider === false ? 'none' : 'layer');
    const showAvatar = settings.htmlShowAvatar === true;
    const defaultTheme = normalizeHtmlThemeId(settings.htmlDefaultTheme);
    const tavernThemeSnapshot = detectTavernThemeColors();
    const resolvedThemes = HTML_THEME_PRESETS.map(preset => ({
        id: preset.id,
        shortLabel: preset.shortLabel,
        vars: preset.id === 'tavern' ? tavernThemeSnapshot.vars : preset.vars
    }));
    const defaultThemeObj = resolvedThemes.find(t => t.id === defaultTheme) || resolvedThemes.find(t => t.id === 'light');
    const themeCssRules = [
        buildHtmlThemeCssRule(':root', defaultThemeObj.vars),
        ...resolvedThemes.map(t => buildHtmlThemeCssRule(`body[data-theme="${t.id}"]`, t.vars))
    ].join('\n');
    const themeOptionsHtml = resolvedThemes.map(t =>
        `<option value="${escapeAttr(t.id)}"${t.id === defaultTheme ? ' selected' : ''}>${escapeHtml(t.shortLabel)}</option>`
    ).join('');
    const { bodyFontFamily, importedCss } = await buildHtmlFontConfigAsync();
    const safeImportedCss = importedCss ? importedCss.replace(/<\/style>/gi, '') : '';
    const avatarCache = new Map();

    for (const layer of selectedLayers) {
        const msgHtmlList = [];
        const previewSnippets = [];
        const characterSnippets = [];
        let hasCharacterContent = false;
        for (const m of layer.messages) {
            const isUser = Boolean(m.is_user);
            const sender = escapeHtml(m.name || (isUser ? name1 : name2));
            const { cleanText, collapsedBlocks, widgets } = parseMessage(m.mes, false, scanState);

            const detailsHtml = collapsedBlocks.map(b =>
                `<details><summary>${b.title}</summary><pre>${b.content}</pre></details>`
            ).join('');

            const contentHtml = formatContentWithWidgets(cleanText, widgets);
            if (!detailsHtml && !contentHtml) continue;
            exportedMsgCount += 1;
            if (!isUser) hasCharacterContent = true;

            const plainSnippet = cleanText
                .replace(/__PCE_WIDGET_\d+__/g, '[美化卡]')
                .replace(/\*\*([\s\S]+?)\*\*/g, '$1')
                .replace(/\*([^\*\n]+?)\*/g, '$1')
                .replace(/\s+/g, ' ')
                .trim();
            if (plainSnippet) {
                previewSnippets.push(plainSnippet);
                if (!isUser) characterSnippets.push(plainSnippet);
            }

            let avatarHtml = '';
            if (showAvatar) {
                const avatarUrl = resolveAvatarUrlForMessage(m, ctx);
                const dataUrl = await fetchAvatarDataUrl(avatarUrl, avatarCache);
                if (dataUrl) {
                    avatarHtml = `<img class="role-avatar" src="${escapeAttr(dataUrl)}" alt="${sender}">`;
                }
            }

            msgHtmlList.push(`
            <article class="msg ${isUser ? 'user' : 'char'}">
                <div class="role">${avatarHtml}<span>${sender}</span></div>
                ${detailsHtml}
                <div class="content">${contentHtml}</div>
            </article>`);
        }
        const msgsHtml = msgHtmlList.join('\n');

        if (msgsHtml) {
            const turnLabel = layer.isOpening ? '开场白' : `第 ${layer.layerNum} 层`;
            let dividerHtml = '';
            if (dividerMode === 'layer') {
                dividerHtml = `<div class="turn-divider"><span>${escapeHtml(turnLabel)}</span></div>`;
            } else if (dividerMode === 'number') {
                const numText = String(layer.layerNum).padStart(2, '0');
                dividerHtml = `<div class="turn-divider"><span>${escapeHtml(numText)}</span></div>`;
            } else if (dividerMode === 'line') {
                dividerHtml = '<div class="turn-divider turn-divider-plain"></div>';
            }
            renderedTurns.push({
                layerNum: layer.layerNum,
                isOpening: layer.isOpening,
                label: turnLabel,
                preview: buildTurnPreview(previewSnippets, '[折叠 / 美化内容]'),
                characterPreview: buildTurnPreview(characterSnippets, hasCharacterContent ? '[折叠 / 美化内容]' : '[本层无角色发言]'),
                html: `<section class="turn" id="layer-${layer.layerNum}" data-layer="${layer.layerNum}" data-label="${escapeAttr(turnLabel)}">${dividerHtml}${msgsHtml}</section>`
            });
        }
    }

    if (renderedTurns.length === 0) {
        toastr.warning('过滤后没有可导出的内容');
        return;
    }

    let tocDrawerHtml = '';
    let tocScriptHtml = '';
    let tocStyleCss = '';
    if (showToc) {
        const enableDotRail = settings.htmlEnableDotRail !== false;
        const dotRailMinWidth = normalizeDotRailMinWidth(settings.htmlDotRailMinWidth);
        const tocItems = [];
        const openingTurn = renderedTurns.find(t => t.isOpening);
        if (openingTurn) {
            tocItems.push({
                id: `layer-${openingTurn.layerNum}`,
                label: '开场白',
                start: openingTurn.layerNum,
                end: openingTurn.layerNum
            });
        }
        const roundTurns = renderedTurns.filter(t => !t.isOpening);
        const bucketMap = new Map();
        roundTurns.forEach(t => {
            const bucketIdx = Math.floor((t.layerNum - 1) / 10);
            if (!bucketMap.has(bucketIdx)) {
                bucketMap.set(bucketIdx, []);
            }
            bucketMap.get(bucketIdx).push(t);
        });
        bucketMap.forEach(group => {
            const first = group[0].layerNum;
            const last = group[group.length - 1].layerNum;
            const label = first === last ? `第 ${first} 层` : `第 ${first} – ${last} 层`;
            tocItems.push({ id: `layer-${first}`, label, start: first, end: last });
        });

        const tocLinksHtml = tocItems.map(item =>
            `<a class="toc-item" href="#${item.id}" data-start="${item.start}" data-end="${item.end}">${escapeHtml(item.label)}</a>`
        ).join('');
        const railDotsHtml = enableDotRail
            ? renderedTurns.map((t, idx) =>
                `<a class="toc-dot" href="#layer-${t.layerNum}" data-layer="${t.layerNum}" data-title="${escapeAttr(t.label)}" data-preview="${escapeAttr(t.preview)}" data-character-preview="${escapeAttr(t.characterPreview)}" data-meta="${idx + 1} / ${renderedTurns.length}" aria-label="${escapeAttr(t.label)}"></a>`
            ).join('')
            : '';
        const dotRailStyleCss = enableDotRail ? `
.toc-rail { display: none; }
.toc-rail-popover { display: none; }
@media (min-width: ${dotRailMinWidth}px) {
.toc-toggle { display: none; }
.toc-rail { display: flex; flex-direction: column; align-items: center; gap: 6px; position: fixed; top: 50%; left: 18px; transform: translateY(-50%); max-height: calc(100vh - 100px); overflow-y: auto; padding: 8px 6px; z-index: 105; scrollbar-width: none; }
.toc-rail::-webkit-scrollbar { display: none; }
.toc-dot { position: relative; display: block; width: 7px; height: 7px; border-radius: 50%; background: var(--muted); opacity: 0.42; flex-shrink: 0; transition: transform 0.15s ease, opacity 0.15s ease, background 0.15s ease; cursor: pointer; text-decoration: none; }
.toc-dot::after { content: ""; position: absolute; inset: -4px -8px; }
.toc-dot:hover { opacity: 0.88; transform: scale(1.35); background: var(--text); }
.toc-dot.active { opacity: 1; transform: scale(1.4); background: var(--accent, var(--text)); }
.toc-rail-popover { display: block; position: fixed; left: 46px; top: 0; width: 250px; max-width: calc(100vw - 70px); background: var(--drawer-bg); color: var(--text); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 8px 28px rgba(0,0,0,0.16); padding: 10px 12px; z-index: 140; pointer-events: none; opacity: 0; transform: translateX(-4px); transition: opacity 0.14s ease, transform 0.14s ease; font-family: sans-serif; }
.toc-rail-popover.visible { opacity: 1; transform: translateX(0); }
.toc-rail-pop-title { font-size: 13px; font-weight: 600; color: var(--text); margin-bottom: 4px; }
.toc-rail-pop-preview { font-size: 12px; line-height: 1.45; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }
.toc-rail-pop-preview-char, body.hide-user .toc-rail-pop-preview-all { display: none; }
body.hide-user .toc-rail-pop-preview-char { display: -webkit-box; }
.toc-rail-pop-meta { font-size: 11px; color: var(--muted); opacity: 0.8; margin-top: 6px; }
}` : '';

        tocStyleCss = `
.toc-toggle { position: fixed; top: 14px; left: 16px; z-index: 120; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 50%; width: 36px; height: 36px; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 3.5px; padding: 0; cursor: pointer; transition: background 0.15s; }
.toc-toggle:hover { background: var(--user-bg); }
.toc-toggle span { display: block; width: 14px; height: 1.5px; border-radius: 1px; background: var(--text); }
.toc-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.18); z-index: 110; opacity: 0; pointer-events: none; transition: opacity 0.2s; }
body.toc-open .toc-backdrop { opacity: 1; pointer-events: auto; }
.toc-drawer { position: fixed; top: 0; left: 0; bottom: 0; width: 220px; max-width: 76vw; background: var(--drawer-bg); border-right: 1px solid var(--border); border-radius: 0 14px 14px 0; box-shadow: 4px 0 24px rgba(0,0,0,0.08); z-index: 130; transform: translateX(-100%); transition: transform 0.2s ease; display: flex; flex-direction: column; font-family: sans-serif; }
body.toc-open .toc-drawer { transform: translateX(0); }
.toc-header { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-bottom: 1px solid var(--border); font-size: 13px; color: var(--muted); gap: 8px; }
.toc-header-title { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.toc-current { font-size: 11px; color: var(--text); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.toc-close { background: none; border: none; color: var(--text); font-size: 18px; line-height: 1; cursor: pointer; width: 28px; height: 28px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; padding: 0; flex-shrink: 0; transition: background 0.15s; }
.toc-close:hover { background: var(--user-bg); }
.toc-list { overflow-y: auto; padding: 8px 10px; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.toc-item { display: block; padding: 8px 12px; color: var(--text); text-decoration: none; font-size: 13px; border-radius: 5px; transition: background 0.15s; }
.toc-item:hover { background: var(--user-bg); }
.toc-item.active { background: var(--user-bg); font-weight: 600; }${dotRailStyleCss}`;

        const dotRailHtml = enableDotRail ? `
<nav class="toc-rail" aria-label="常驻层数导航">${railDotsHtml}</nav>
<div id="toc-rail-popover" class="toc-rail-popover" aria-hidden="true">
<div class="toc-rail-pop-title"></div>
<div class="toc-rail-pop-preview toc-rail-pop-preview-all"></div>
<div class="toc-rail-pop-preview toc-rail-pop-preview-char"></div>
<div class="toc-rail-pop-meta"></div>
</div>` : '';

        tocDrawerHtml = `
<button class="toc-toggle" aria-label="打开目录" onclick="document.body.classList.toggle('toc-open'); if(document.body.classList.contains('toc-open')) { const a = document.querySelector('.toc-item.active'); if (a) a.scrollIntoView({ block: 'nearest' }); }"><span></span><span></span><span></span></button>
<div class="toc-backdrop" onclick="document.body.classList.remove('toc-open')"></div>
<aside class="toc-drawer" aria-label="层数目录">
<div class="toc-header">
    <div class="toc-header-title">
        <span>目录</span>
        <span id="toc-current-layer" class="toc-current"></span>
    </div>
    <button class="toc-close" aria-label="关闭目录" onclick="document.body.classList.remove('toc-open')">&times;</button>
</div>
<nav class="toc-list">${tocLinksHtml}</nav>
</aside>${dotRailHtml}`;

        tocScriptHtml = `
const tocItems = Array.from(document.querySelectorAll('.toc-item'));
const tocDots = Array.from(document.querySelectorAll('.toc-dot'));
const tocRailEl = document.querySelector('.toc-rail');
const tocPopoverEl = document.getElementById('toc-rail-popover');
const tocPopTitleEl = tocPopoverEl ? tocPopoverEl.querySelector('.toc-rail-pop-title') : null;
const tocPopPreviewEl = tocPopoverEl?.querySelector('.toc-rail-pop-preview-all');
const tocPopCharacterPreviewEl = tocPopoverEl?.querySelector('.toc-rail-pop-preview-char');
const tocPopMetaEl = tocPopoverEl ? tocPopoverEl.querySelector('.toc-rail-pop-meta') : null;
const turnEls = Array.from(document.querySelectorAll('.turn[data-layer]'));
const tocCurrentEl = document.getElementById('toc-current-layer');
let tocTicking = false;
function updateActiveLayer() {
tocTicking = false;
if (!turnEls.length) return;
let currentTurn = turnEls[0];
for (const el of turnEls) {
    const rect = el.getBoundingClientRect();
    if (rect.top <= 120) {
        currentTurn = el;
    } else {
        break;
    }
}
const layerNum = parseInt(currentTurn.dataset.layer || '0', 10);
const label = currentTurn.dataset.label || '';
if (tocCurrentEl && label) {
    tocCurrentEl.textContent = '当前：' + label;
}
tocItems.forEach(item => {
    const start = parseInt(item.dataset.start || '0', 10);
    const end = parseInt(item.dataset.end || '0', 10);
    item.classList.toggle('active', layerNum >= start && layerNum <= end);
});
tocDots.forEach(dot => {
    const dotLayer = parseInt(dot.dataset.layer || '0', 10);
    const isActive = dotLayer === layerNum;
    dot.classList.toggle('active', isActive);
    if (isActive && tocRailEl) {
        const railRect = tocRailEl.getBoundingClientRect();
        const dotRect = dot.getBoundingClientRect();
        if (dotRect.top < railRect.top + 8 || dotRect.bottom > railRect.bottom - 8) {
            dot.scrollIntoView({ block: 'nearest' });
        }
    }
});
}
window.addEventListener('scroll', () => {
if (!tocTicking) {
    tocTicking = true;
    requestAnimationFrame(updateActiveLayer);
}
}, { passive: true });
updateActiveLayer();
[...tocItems, ...tocDots].forEach(link => {
link.addEventListener('click', (e) => {
    const targetId = link.getAttribute('href').slice(1);
    const el = document.getElementById(targetId);
    if (el) {
        e.preventDefault();
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    document.body.classList.remove('toc-open');
});
});
if (tocRailEl && tocPopoverEl) {
tocDots.forEach(dot => {
    dot.addEventListener('mouseenter', () => {
        if (tocPopTitleEl) tocPopTitleEl.textContent = dot.dataset.title || '';
        if (tocPopPreviewEl) tocPopPreviewEl.textContent = dot.dataset.preview || '';
        if (tocPopCharacterPreviewEl) tocPopCharacterPreviewEl.textContent = dot.dataset.characterPreview || '';
        if (tocPopMetaEl) tocPopMetaEl.textContent = dot.dataset.meta || '';
        tocPopoverEl.classList.add('visible');
        const dotRect = dot.getBoundingClientRect();
        const popHeight = tocPopoverEl.offsetHeight || 96;
        const rawTop = dotRect.top + dotRect.height / 2 - popHeight / 2;
        const clampedTop = Math.max(12, Math.min(window.innerHeight - popHeight - 12, rawTop));
        tocPopoverEl.style.top = clampedTop + 'px';
    });
});
tocRailEl.addEventListener('mouseleave', () => {
    tocPopoverEl.classList.remove('visible');
});
}
document.addEventListener('keydown', (e) => {
if (e.key === 'Escape') document.body.classList.remove('toc-open');
});`;
    }

    const rangeText = buildRangeLabel(selectedLayers);

    const headPart = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(name2)} - 聊天存档</title>
<style>
${safeImportedCss ? safeImportedCss + '\n' : ''}${themeCssRules}
body { margin: 0; background: var(--bg); color: var(--text); font-family: ${bodyFontFamily}; line-height: 1.85; font-size: 17px; transition: background 0.2s, color 0.2s; }${tocStyleCss}
.toolbar { position: fixed; top: 14px; right: 16px; z-index: 120; font-family: sans-serif; }
.toolbar-menu-btn { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 50%; width: 36px; height: 36px; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 3px; padding: 0; cursor: pointer; transition: background 0.15s; }
.toolbar-menu-btn:hover { background: var(--user-bg); }
.toolbar-menu-btn span { display: block; width: 3px; height: 3px; border-radius: 50%; background: var(--text); }
.toolbar-dropdown { position: absolute; top: calc(100% + 8px); right: 0; width: max-content; min-width: 144px; background: var(--drawer-bg); border: 1px solid var(--border); border-radius: 14px; box-shadow: 0 8px 28px rgba(0,0,0,0.12); padding: 6px; display: none; flex-direction: column; gap: 2px; }
.toolbar.open .toolbar-dropdown { display: flex; }
.toolbar-dropdown button { width: 100%; text-align: left; background: transparent; color: var(--text); border: none; border-radius: 8px; padding: 8px 12px; font-size: 13px; cursor: pointer; font-family: sans-serif; display: flex; justify-content: space-between; align-items: center; gap: 16px; white-space: nowrap; transition: background 0.15s; }
.toolbar-dropdown button:hover { background: var(--user-bg); }
.toolbar-dropdown button.is-active { font-weight: 500; }
.toolbar-dropdown button::after { content: ""; width: 14px; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; line-height: 1; flex-shrink: 0; color: var(--accent, var(--text)); }
.toolbar-dropdown button.is-active::after { content: "✓"; }
.toolbar-theme-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 12px; font-size: 13px; color: var(--muted); white-space: nowrap; border-radius: 8px; }
.toolbar-select { background: var(--user-bg); color: var(--text); border: none; border-radius: 8px; padding: 4px 8px; font-size: 12px; cursor: pointer; font-family: sans-serif; width: auto; min-width: 0; }
.container { max-width: 680px; margin: 0 auto; padding: 56px 20px 80px; }
header { border-bottom: 1px solid var(--accent, var(--text)); padding-bottom: 16px; margin-bottom: 40px; }
header h1 { margin: 0 0 6px; font-size: 24px; font-weight: normal; }
.meta { font-size: 12px; color: var(--muted); font-family: sans-serif; }
.turn { scroll-margin-top: 56px; }
.turn + .turn { margin-top: 28px; }
.turn-divider { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; color: var(--muted); font-size: 11px; font-family: sans-serif; letter-spacing: 0.08em; }
.turn-divider::before { content: ""; flex: 1; height: 1px; background: linear-gradient(to right, transparent, var(--border) 35%, var(--border)); }
.turn-divider::after { content: ""; flex: 1; height: 1px; background: linear-gradient(to left, transparent, var(--border) 35%, var(--border)); }
.turn-divider.turn-divider-plain { gap: 0; }
.turn-divider.turn-divider-plain::before { background: linear-gradient(to right, transparent, var(--border) 15%, var(--border) 85%, transparent); }
.turn-divider.turn-divider-plain::after { display: none; }
.msg { margin-bottom: 24px; }
.msg:last-child { margin-bottom: 0; }
.role { display: flex; align-items: center; gap: 8px; font-size: 12px; letter-spacing: 0.08em; color: var(--muted); margin-bottom: 8px; font-family: sans-serif; font-weight: 600; }
.role-avatar { width: 26px; height: 26px; border-radius: 50%; object-fit: cover; border: 1px solid var(--border); flex-shrink: 0; }
.msg.user { background: var(--user-bg); padding: 16px 20px; border-radius: 5px; }
.content p { margin: 0 0 1em; }
.content p:last-child { margin-bottom: 0; }
.content em { color: var(--em, inherit); }
.content .quote { color: var(--quote, var(--accent, inherit)); }
.widget-box { margin: 10px 0; width: 100%; }
.pce-widget-frame { width: 100%; height: 42px; border: none; display: block; background: transparent; }
details { margin: 8px 0 12px; font-size: 13px; color: var(--muted); border: 1px solid var(--border); border-radius: 5px; padding: 6px 10px; font-family: sans-serif; }
summary { cursor: pointer; user-select: none; }
details pre { white-space: pre-wrap; word-break: break-all; margin: 8px 0 0; font-size: 12px; }
body.hide-user .msg.user { display: none; }
body.hide-widgets .widget-box { display: none; }
body.hide-layer-nav .layer-nav { display: none; }
.layer-nav { position: fixed; right: 24px; bottom: 22vh; z-index: 120; display: flex; flex-direction: column; gap: 8px; }
.layer-nav-btn { width: 38px; height: 38px; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 50%; display: flex; align-items: center; justify-content: center; padding: 0; cursor: pointer; opacity: 0.85; transition: opacity 0.15s, background 0.15s, border-color 0.15s; }
.layer-nav-btn:hover:not(:disabled) { opacity: 1; background: var(--user-bg); border-color: var(--accent, var(--text)); }
.layer-nav-btn:disabled { opacity: 0.3; cursor: default; }
.layer-nav-btn svg { width: 15px; height: 15px; stroke: currentColor; stroke-width: 2; fill: none; stroke-linecap: round; stroke-linejoin: round; }
@media (max-width: 600px) {
body { font-size: 16px; line-height: 1.75; }
.container { padding: 48px 16px 60px; }
.layer-nav { right: 20px; bottom: 24vh; }
}
</style>
</head>
<body data-theme="${escapeAttr(defaultTheme)}">${tocDrawerHtml}
<div class="toolbar" id="pce-toolbar">
<button type="button" class="toolbar-menu-btn" aria-label="打开阅读菜单" onclick="document.getElementById('pce-toolbar').classList.toggle('open')"><span></span><span></span><span></span></button>
<div class="toolbar-dropdown">
    <button type="button" onclick="document.body.classList.toggle('hide-widgets'); this.classList.toggle('is-active');">隐藏美化</button>
    ${includeUser ? '<button type="button" onclick="document.body.classList.toggle(\'hide-user\'); this.classList.toggle(\'is-active\');">仅看角色</button>' : ''}
    <button type="button" class="is-active" onclick="document.body.classList.toggle('hide-layer-nav'); this.classList.toggle('is-active');">楼层跳转</button>
    <label class="toolbar-theme-row">
        <span>配色</span>
        <select class="toolbar-select" aria-label="切换配色" onchange="document.body.setAttribute('data-theme', this.value)">${themeOptionsHtml}</select>
    </label>
</div>
</div>
<div class="layer-nav" id="pce-layer-nav" aria-label="楼层快速跳转">
<button type="button" class="layer-nav-btn" id="pce-nav-prev" aria-label="上一层" title="上一层 (←)"><svg viewBox="0 0 24 24"><polyline points="18 15 12 9 6 15"></polyline></svg></button>
<button type="button" class="layer-nav-btn" id="pce-nav-next" aria-label="下一层" title="下一层 (→)"><svg viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg></button>
</div>
<div class="container">
<header>
    <h1>${escapeHtml(name2)}</h1>
    <div class="meta">存档日期：${dateStr} · ${escapeHtml(rangeText)} · 共 ${exportedMsgCount} 条记录</div>
</header>
<main>`;

    const tailPart = `</main>
</div>
<script>${tocScriptHtml}
(function() {
const allTurns = Array.from(document.querySelectorAll('.turn[data-layer]'));
const prevBtn = document.getElementById('pce-nav-prev');
const nextBtn = document.getElementById('pce-nav-next');
if (!prevBtn || !nextBtn) return;
function getVisibleTurns() {
    return allTurns.filter(el => el.getBoundingClientRect().height > 0);
}
function getCurrentTurnIndex(turns) {
    if (!turns.length) return -1;
    let idx = 0;
    for (let i = 0; i < turns.length; i++) {
        if (turns[i].getBoundingClientRect().top <= 120) {
            idx = i;
        } else {
            break;
        }
    }
    return idx;
}
function updateNavButtons() {
    const turns = getVisibleTurns();
    const idx = getCurrentTurnIndex(turns);
    prevBtn.disabled = idx <= 0;
    nextBtn.disabled = idx < 0 || idx >= turns.length - 1;
}
function jumpLayer(delta) {
    const turns = getVisibleTurns();
    if (!turns.length) return;
    const idx = getCurrentTurnIndex(turns);
    const targetIdx = Math.max(0, Math.min(turns.length - 1, idx + delta));
    if (targetIdx !== idx) {
        turns[targetIdx].scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}
prevBtn.addEventListener('click', () => jumpLayer(-1));
nextBtn.addEventListener('click', () => jumpLayer(1));
document.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && !sel.isCollapsed) return;
    if (e.key === 'ArrowLeft') {
        e.preventDefault();
        jumpLayer(-1);
    } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        jumpLayer(1);
    }
});
let navTicking = false;
window.addEventListener('scroll', () => {
    if (!navTicking) {
        navTicking = true;
        requestAnimationFrame(() => {
            navTicking = false;
            updateNavButtons();
        });
    }
}, { passive: true });
updateNavButtons();
})();
document.addEventListener('click', (e) => {
const tb = document.getElementById('pce-toolbar');
if (tb && tb.classList.contains('open') && !tb.contains(e.target)) {
    tb.classList.remove('open');
}
});
document.addEventListener('keydown', (e) => {
if (e.key === 'Escape') {
    const tb = document.getElementById('pce-toolbar');
    if (tb) tb.classList.remove('open');
}
});
function bindFrameResize(f) {
const sync = () => {
    try {
        const doc = f.contentWindow && f.contentWindow.document;
        if (!doc || !doc.body) return;
        let h = 0;
        for (const ch of doc.body.children) {
            const r = ch.getBoundingClientRect();
            if (r.height > 0 && r.bottom > h) h = r.bottom;
        }
        if (h <= 10) h = doc.body.offsetHeight || 0;
        h = Math.ceil(h);
        if (h > 10 && f.dataset.lastH !== String(h)) {
            f.dataset.lastH = String(h);
            f.style.height = (h + 6) + 'px';
        }
    } catch (e) {}
};
const attach = () => {
    if (f.dataset.pceBound === '1') {
        sync();
        return;
    }
    try {
        const doc = f.contentWindow && f.contentWindow.document;
        if (!doc || !doc.body) return;
        f.dataset.pceBound = '1';
        sync();
        if (window.ResizeObserver) {
            new ResizeObserver(sync).observe(doc.body);
        }
        doc.addEventListener('click', () => {
            setTimeout(sync, 60);
            setTimeout(sync, 250);
        });
        doc.addEventListener('transitionend', sync);
        setTimeout(sync, 150);
        setTimeout(sync, 500);
    } catch (e) {}
};
f.addEventListener('load', attach);
if (f.contentWindow && f.contentWindow.document && f.contentWindow.document.readyState === 'complete') {
    attach();
}
}
document.querySelectorAll('.pce-widget-frame').forEach(bindFrameResize);
</script>
</body>
</html>`;

    const blobParts = [headPart];
    for (let i = 0; i < renderedTurns.length; i++) {
        if (i > 0) blobParts.push('\n');
        blobParts.push(renderedTurns[i].html);
    }
    blobParts.push(tailPart);
    renderedTurns.length = 0;

    downloadFile(`${name2}_${dateStr}.html`, blobParts, 'text/html;charset=utf-8');
}

