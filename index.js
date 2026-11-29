jQuery(async () => {
    const EXT_NAME = new URL(import.meta.url).pathname.split('/').slice(-2, -1)[0] || 'chat-history-prettier';
    const EXT_PATH = `third-party/${EXT_NAME}`;

    const defaultSettings = {
        showInWand: true,
        tagActions: {
            'comment:html': 'strip',
            'angle:content': 'unwrap',
            'angle:story': 'unwrap',
            'angle:text': 'unwrap',
            'angle:output': 'unwrap',
            'angle:response': 'unwrap',
            'angle:本轮用户输入': 'unwrap',
            'angle:think': 'collapse',
            'angle:thought': 'collapse',
            'angle:thinking': 'collapse',
            'angle:analysis': 'collapse',
            'angle:updatevariable': 'collapse',
            'angle:details': 'collapse',
            'angle:recall': 'strip',
            'angle:supplement': 'strip',
            'bracket:choice': 'collapse',
            'bracket:think': 'collapse',
            'bracket:status': 'collapse'
        },
        selectedRegexIds: [],
        htmlWidgetMode: 'render'
    };

    const context = SillyTavern.getContext();
    if (!context.extensionSettings[EXT_NAME]) {
        context.extensionSettings[EXT_NAME] = structuredClone(defaultSettings);
    }
    const settings = Object.assign({}, defaultSettings, context.extensionSettings[EXT_NAME]);
    settings.tagActions = Object.assign({}, defaultSettings.tagActions, settings.tagActions || {});
    context.extensionSettings[EXT_NAME] = settings;

    function saveSettings() {
        context.saveSettingsDebounced();
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function escapeAttr(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;');
    }

    function escapeRegExp(str) {
        return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function getPresetRegexScripts(ctx) {
        const collected = [];
        const seen = new Set();
        const pushUnique = (arr) => {
            if (!Array.isArray(arr)) return;
            arr.forEach(s => {
                if (s && s.findRegex) {
                    const key = s.id || `${s.scriptName}_${s.findRegex}`;
                    if (!seen.has(key)) {
                        seen.add(key);
                        collected.push(s);
                    }
                }
            });
        };

        pushUnique(ctx.chatCompletionSettings?.preset_regex);
        pushUnique(ctx.chatCompletionSettings?.regex_scripts);
        pushUnique(ctx.chatCompletionSettings?.extensions?.regex_scripts);
        pushUnique(ctx.extensionSettings?.preset_regex);

        const activePresetName = ctx.chatCompletionSettings?.preset_settings_openai;
        const presets = ctx.chatCompletionSettings?.presets;
        if (activePresetName && presets && presets[activePresetName]) {
            pushUnique(presets[activePresetName].preset_regex);
            pushUnique(presets[activePresetName].regex_scripts);
            pushUnique(presets[activePresetName].extensions?.regex_scripts);
        }

        return collected;
    }

    function getActiveRegexScripts() {
        const ctx = SillyTavern.getContext();
        const globalScripts = Array.isArray(ctx.extensionSettings?.regex) ? ctx.extensionSettings.regex : [];
        const charId = ctx.characterId;
        const charScripts = (charId !== undefined && ctx.characters?.[charId]?.data?.extensions?.regex_scripts)
            ? ctx.characters[charId].data.extensions.regex_scripts
            : [];
        const presetScripts = getPresetRegexScripts(ctx);

        const disabledIds = new Set();
        $('.regex_script_item').each(function () {
            const $item = $(this);
            const id = $item.attr('id') || $item.data('id');
            if (!id) return;
            const $toggle = $item.find('input[type="checkbox"]').first();
            const isStrike = $item.find('.regex_script_name').css('text-decoration-line') === 'line-through';
            let itemEnabled = true;

            if ($item.hasClass('disabled') || isStrike) { itemEnabled = false; } else if ($toggle.length) {
                if ($toggle.hasClass('disable_regex')) {
                    itemEnabled = !$toggle.is(':checked');
                } else {
                    itemEnabled = $toggle.is(':checked');
                }
            }

            const $group =$item.parent().closest('[class*="group"], .inline-drawer');
            if ($group.length) {
                const $gToggle =$group.children().first().find('input[type="checkbox"]').first();
                if ($gToggle.length && !$gToggle.is(':checked')) {
                    itemEnabled = false;
                }
            }

            if (!itemEnabled) {
                disabledIds.add(String(id));
            }
        });

        const groupStateMap = new Map();
        const possibleGroupStores = [
            ctx.extensionSettings?.regex_groups,
            ctx.extensionSettings?.regexGroups,
            ctx.extensionSettings?.['regex-groups'],
            ctx.extensionSettings?.st_regex_groups
        ];
        possibleGroupStores.forEach(store => {
            if (Array.isArray(store)) {
                store.forEach(g => {
                    if (g && g.id !== undefined) {
                        groupStateMap.set(String(g.id), g.enabled !== false && g.disabled !== true);
                    }
                });
            } else if (store && typeof store === 'object') {
                Object.entries(store).forEach(([k, v]) => {
                    if (v && typeof v === 'object') {
                        groupStateMap.set(String(k), v.enabled !== false && v.disabled !== true);
                    } else if (typeof v === 'boolean') {
                        groupStateMap.set(String(k), v);
                    }
                });
            }
        });

        const all = [
            ...presetScripts.map(s => ({ ...s, scope: '预设' })),
            ...charScripts.map(s => ({ ...s, scope: '角色' })),
            ...globalScripts.map(s => ({ ...s, scope: '全局' }))
        ];

        return all.filter(s => {
            if (!s || !s.findRegex) return false;
            if (s.disabled === true) return false;
            const sid = String(s.id || '');
            if (sid && disabledIds.has(sid)) return false;
            const gid = s.groupId ?? s.group;
            if (gid !== undefined && gid !== null && groupStateMap.has(String(gid))) {
                if (groupStateMap.get(String(gid)) === false) return false;
            }
            return true;
        });
    }

    const IGNORED_HTML_TAGS = new Set([
        'br', 'hr', 'p', 'span', 'div', 'em', 'i', 'b', 'strong', 'u', 's',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'a', 'img',
        'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre', 'code', 'blockquote',
        'style', 'script', 'html', 'head', 'body', 'meta', 'link', 'title',
        'summary', 'svg', 'path', 'button', 'input', 'textarea', 'select', 'option', 'label',
        'statusplaceholderimpl'
    ]);

    function scanChatTags() {
        const { chat } = SillyTavern.getContext();
        const messages = Array.isArray(chat) ? chat.filter(m => !m.is_system) : [];
        const activeScripts = getActiveRegexScripts();
        const tagMap = new Map();
        const topLevelKeys = new Set();
        const childKeyMap = new Map();

        const ensureTag = (type, rawName, displayOverride = null) => {
            const lower = rawName.toLowerCase();
            if (type === 'angle' && IGNORED_HTML_TAGS.has(lower)) return null;
            const key = `${type}:${lower}`;
            if (!tagMap.has(key)) {
                tagMap.set(key, {
                    key,
                    type,
                    name: rawName,
                    lower,
                    display: displayOverride || (type === 'angle' ? `<${rawName}>` : `[${rawName}]`),
                    count: 0,
                    matchedRegex: null,
                    isTopLevel: false,
                    children: []
                });
            }
            return tagMap.get(key);
        };

        messages.forEach(m => {
            let text = (m.mes || '').replace(/```[\s\S]*?```/g, s => ' '.repeat(s.length));
            const spans = [];

            text = text.replace(/<!--[\s\S]*?-->/g, (matched, offset) => {
                const item = ensureTag('comment', 'html', '<!-- 注释/草稿 -->');
                if (item) {
                    item.count += 1;
                    spans.push({ key: item.key, start: offset, end: offset + matched.length });
                }
                return ' '.repeat(matched.length);
            });

            const tokenRegex = /<(\/?)([a-zA-Z\u4e00-\u9fa5][a-zA-Z0-9_\-\u4e00-\u9fa5]*)(?:\s[^<>]*?)?(\/?)>|\[(\/?)([a-zA-Z\u4e00-\u9fa5][a-zA-Z0-9_\-\u4e00-\u9fa5]*)(?:=[^\]]*)?\](?!\()/g;
            const stack = [];
            let match;
            while ((match = tokenRegex.exec(text)) !== null) {
                if (match[2]) {
                    if (match[3] === '/') continue;
                    const isClose = match[1] === '/';
                    const rawName = match[2];
                    const lower = rawName.toLowerCase();
                    if (IGNORED_HTML_TAGS.has(lower)) continue;
                    const key = `angle:${lower}`;
                    if (!isClose) {
                        stack.push({ key, type: 'angle', rawName, start: match.index });
                    } else {
                        for (let i = stack.length - 1; i >= 0; i--) {
                            if (stack[i].key === key) {
                                const open = stack.splice(i, stack.length - i)[0];
                                const item = ensureTag('angle', open.rawName);
                                if (item) {
                                    item.count += 1;
                                    spans.push({ key: item.key, start: open.start, end: match.index + match[0].length });
                                }
                                break;
                            }
                        }
                    }
                } else if (match[5]) {
                    const isClose = match[4] === '/';
                    const rawName = match[5];
                    const lower = rawName.toLowerCase();
                    const key = `bracket:${lower}`;
                    if (!isClose) {
                        stack.push({ key, type: 'bracket', rawName, start: match.index });
                    } else {
                        for (let i = stack.length - 1; i >= 0; i--) {
                            if (stack[i].key === key) {
                                const open = stack.splice(i, stack.length - i)[0];
                                const item = ensureTag('bracket', open.rawName);
                                if (item) {
                                    item.count += 1;
                                    spans.push({ key: item.key, start: open.start, end: match.index + match[0].length });
                                }
                                break;
                            }
                        }
                    }
                }
            }

            spans.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
            const active = [];
            for (const sp of spans) {
                while (active.length && sp.start >= active[active.length - 1].end) {
                    active.pop();
                }
                if (active.length === 0) {
                    topLevelKeys.add(sp.key);
                } else {
                    const parentKey = active[active.length - 1].key;
                    if (parentKey !== sp.key) {
                        if (!childKeyMap.has(parentKey)) childKeyMap.set(parentKey, new Set());
                        childKeyMap.get(parentKey).add(sp.key);
                    }
                }
                active.push(sp);
            }
        });

        tagMap.forEach(item => {
            item.isTopLevel = topLevelKeys.has(item.key);
            const cSet = childKeyMap.get(item.key);
            if (cSet) {
                item.children = Array.from(cSet).map(k => tagMap.get(k)).filter(Boolean);
            }

            if (item.type !== 'comment') {
                const nameEsc = escapeRegExp(item.name);
                const patternCheck = item.type === 'angle'
                    ? new RegExp(`<\\s*${nameEsc}\\b`, 'i')
                    : new RegExp(`\\\\?\\[\\s*${nameEsc}\\b`, 'i');

                const matched = activeScripts.find(s => patternCheck.test(s.findRegex));
                if (matched) {
                    item.matchedRegex = matched;
                }
            }

            if (!settings.tagActions[item.key]) {
                if (item.type === 'comment') {
                    settings.tagActions[item.key] = 'strip';
                } else if (item.matchedRegex) {
                    const isBeautify = /```html/i.test(item.matchedRegex.replaceString || '');
                    settings.tagActions[item.key] = isBeautify ? 'keep' : 'collapse';
                } else if (['content', 'story', 'text', 'output', 'response', 'novel', 'chapter', '本轮用户输入'].includes(item.lower)) {
                    settings.tagActions[item.key] = 'unwrap';
                } else {
                    settings.tagActions[item.key] = 'collapse';
                }
            }
        });

        return Array.from(tagMap.values()).sort((a, b) => b.count - a.count);
    }

    function parseRegexString(regexStr) {
        const match = regexStr.match(/^\/([\s\S]+)\/([gimsuy]*)$/);
        if (match) {
            return new RegExp(match[1], match[2].includes('g') ? match[2] : match[2] + 'g');
        }
        return new RegExp(regexStr, 'g');
    }

    function extractHtmlWidgets(text, widgetsOut) {
        return text.replace(/```html\s*([\s\S]*?)```/gi, (_, htmlCode) => {
            if (settings.htmlWidgetMode === 'render') {
                const idx = widgetsOut.length;
                widgetsOut.push(htmlCode.trim());
                return `\n\n__PCE_WIDGET_${idx}__\n\n`;
            }
            return '';
        });
    }

    function applySingleTagRule(text, item, action, collapsedBlocks, isMarkdownExport) {
        if (item.type === 'comment') {
            if (action === 'unwrap') {
                return text.replace(/<!--\s*/g, '').replace(/\s*-->/g, '');
            }
            return text.replace(/<!--[\s\S]*?-->\s*/g, (matched) => {
                if (action === 'collapse' && !isMarkdownExport && matched.trim()) {
                    collapsedBlocks.push({
                        title: 'HTML 注释/草稿',
                        content: escapeHtml(matched.trim())
                    });
                }
                return '';
            });
        }

        const nameEsc = escapeRegExp(item.name);

        if (item.type === 'angle') {
            if (action === 'unwrap') {
                const openTag = new RegExp(`<${nameEsc}\\b[^>]*>\\s*`, 'gi');
                const closeTag = new RegExp(`\\s*<\\/${nameEsc}>`, 'gi');
                return text.replace(openTag, '').replace(closeTag, '');
            }
            const pairRegex = new RegExp(`<${nameEsc}\\b[^>]*>([\\s\\S]*?)<\\/${nameEsc}>\\s*`, 'gi');
            text = text.replace(pairRegex, (matched) => {
                if (action === 'collapse' && !isMarkdownExport && matched.trim()) {
                    collapsedBlocks.push({
                        title: `标签内容：<${escapeHtml(item.name)}>`,
                        content: escapeHtml(matched.trim())
                    });
                }
                return '';
            });
            const unclosedRegex = new RegExp(`<${nameEsc}\\b[^>]*>[\\s\\S]*$`, 'gi');
            text = text.replace(unclosedRegex, (matched) => {
                if (action === 'collapse' && !isMarkdownExport && matched.trim()) {
                    collapsedBlocks.push({
                        title: `标签内容：<${escapeHtml(item.name)}>`,
                        content: escapeHtml(matched.trim())
                    });
                }
                return '';
            });
            return text;
        } else {
            if (action === 'unwrap') {
                const openTag = new RegExp(`\\[${nameEsc}(?:=[^\\]]*)?\\]\\s*`, 'gi');
                const closeTag = new RegExp(`\\s*\\[\\/${nameEsc}\\]`, 'gi');
                return text.replace(openTag, '').replace(closeTag, '');
            }
            const pairRegex = new RegExp(`\\[${nameEsc}(?:=[^\\]]*)?\\]([\\s\\S]*?)\\[\\/${nameEsc}\\]\\s*`, 'gi');
            text = text.replace(pairRegex, (matched) => {
                if (action === 'collapse' && !isMarkdownExport && matched.trim()) {
                    collapsedBlocks.push({
                        title: `标签内容：[${escapeHtml(item.name)}]`,
                        content: escapeHtml(matched.trim())
                    });
                }
                return '';
            });
            const unclosedRegex = new RegExp(`\\[${nameEsc}(?:=[^\\]]*)?\\][\\s\\S]*$`, 'gi');
            text = text.replace(unclosedRegex, (matched) => {
                if (action === 'collapse' && !isMarkdownExport && matched.trim()) {
                    collapsedBlocks.push({
                        title: `标签内容：[${escapeHtml(item.name)}]`,
                        content: escapeHtml(matched.trim())
                    });
                }
                return '';
            });
            return text;
        }
    }

    function parseMessage(rawText, isMarkdownExport = false, scannedTags = []) {
        let text = rawText || '';
        const collapsedBlocks = [];
        const widgets = [];

        text = text.replace(/<StatusPlaceHolderImpl\s*\/?>/gi, '');
        text = extractHtmlWidgets(text, widgets);

        scannedTags.forEach(item => {
            const action = settings.tagActions[item.key] || 'keep';
            if (action === 'unwrap' || action === 'strip') {
                text = applySingleTagRule(text, item, action, collapsedBlocks, isMarkdownExport);
            }
        });

        const activeScripts = getActiveRegexScripts();
        activeScripts.forEach(script => {
            const scriptKey = script.id || `${script.scriptName}_${script.findRegex}`;
            if (settings.selectedRegexIds.includes(scriptKey)) {
                try {
                    const regex = parseRegexString(script.findRegex);
                    const replaceStr = script.replaceString || '';
                    const isBeautifyRegex = /```html/i.test(replaceStr);

                    text = text.replace(regex, (...args) => {
                        const matched = args[0];
                        if (isBeautifyRegex) {
                            if (settings.htmlWidgetMode === 'strip') {
                                return '';
                            }
                            let rendered = replaceStr.replace(/\{\{match\}\}/gi, matched);
                            rendered = rendered.replace(/\$(\d+)/g, (_, n) => args[Number(n)] ?? '');
                            return rendered;
                        } else {
                            if (!isMarkdownExport && matched.trim()) {
                                collapsedBlocks.push({
                                    title: `正则剥离：${escapeHtml(script.scriptName || '未命名规则')}`,
                                    content: escapeHtml(matched.trim())
                                });
                            }
                            return replaceStr;
                        }
                    });

                    text = extractHtmlWidgets(text, widgets);
                } catch (e) {
                    console.warn('[PrettyChatExport] Regex parse error:', script.scriptName, e);
                }
            }
        });

        scannedTags.forEach(item => {
            const action = settings.tagActions[item.key] || 'keep';
            if (action === 'collapse') {
                text = applySingleTagRule(text, item, 'collapse', collapsedBlocks, isMarkdownExport);
            }
        });

        return {
            cleanText: text.trim(),
            collapsedBlocks,
            widgets
        };
    }

    function formatContentWithWidgets(text, widgets) {
        const blocks = text.split(/\n{2,}/);
        return blocks.map(block => {
            const trimmed = block.trim();
            if (!trimmed) return '';
            const widgetMatch = trimmed.match(/^__PCE_WIDGET_(\d+)__$/);
            if (widgetMatch) {
                const widgetHtml = widgets[Number(widgetMatch[1])] || '';
                return `<div class="widget-box"><iframe class="pce-widget-frame" scrolling="no" sandbox="allow-scripts allow-same-origin" srcdoc="${escapeAttr(widgetHtml)}"></iframe></div>`;
            }
            let html = escapeHtml(trimmed);
            html = html.replace(/\*\*([\s\S]+?)\*\*/g, '<strong>$1</strong>');
            html = html.replace(/\*([^\*\n]+?)\*/g, '<em>$1</em>');
            return `<p>${html.replace(/\n/g, '<br>')}</p>`;
        }).join('');
    }

    function downloadFile(filename, content, mimeType) {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function exportAsHtml() {
        const { chat, name1, name2 } = SillyTavern.getContext();
        if (!chat || chat.length === 0) {
            toastr.warning('当前没有可导出的聊天记录');
            return;
        }
        const scannedTags = scanChatTags();
        const messages = chat.filter(m => !m.is_system);
        const dateStr = new Date().toISOString().slice(0, 10);

        const bodyHtml = messages.map(m => {
            const isUser = Boolean(m.is_user);
            const sender = escapeHtml(m.name || (isUser ? name1 : name2));
            const { cleanText, collapsedBlocks, widgets } = parseMessage(m.mes, false, scannedTags);

            const detailsHtml = collapsedBlocks.map(b =>
                `<details><summary>${b.title}</summary><pre>${b.content}</pre></details>`
            ).join('');

            const contentHtml = formatContentWithWidgets(cleanText, widgets);
            if (!detailsHtml && !contentHtml) return '';

            return `
            <article class="msg ${isUser ? 'user' : 'char'}">
                <div class="role">${sender}</div>
                ${detailsHtml}
                <div class="content">${contentHtml}</div>
            </article>`;
        }).join('\n');

        const fullHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(name2)} - 聊天存档</title>
<style>
:root { --bg: #ffffff; --text: #1a1a1a; --muted: #666666; --border: #e0e0e0; --user-bg: #f6f6f6; }
body.dark { --bg: #141414; --text: #e2e2e2; --muted: #888888; --border: #2e2e2e; --user-bg: #1e1e1e; }
body { margin: 0; background: var(--bg); color: var(--text); font-family: "KingHwaOldSong", "Noto Serif SC", "Songti SC", serif; line-height: 1.85; font-size: 17px; transition: background 0.2s, color 0.2s; }
.toolbar { position: fixed; top: 14px; right: 16px; display: flex; gap: 8px; z-index: 100; }
.toolbar button { background: var(--bg); color: var(--text); border: 1px solid var(--border); padding: 4px 10px; font-size: 12px; cursor: pointer; font-family: sans-serif; }
.container { max-width: 680px; margin: 0 auto; padding: 56px 20px 80px; }
header { border-bottom: 1px solid var(--text); padding-bottom: 16px; margin-bottom: 40px; }
header h1 { margin: 0 0 6px; font-size: 24px; font-weight: normal; }
.meta { font-size: 12px; color: var(--muted); font-family: sans-serif; }
.msg { margin-bottom: 34px; }
.role { font-size: 12px; letter-spacing: 0.08em; color: var(--muted); margin-bottom: 8px; font-family: sans-serif; font-weight: 600; }
.msg.user { background: var(--user-bg); padding: 16px 20px; border-left: 2px solid var(--text); }
.content p { margin: 0 0 1em; }
.content p:last-child { margin-bottom: 0; }
.widget-box { margin: 10px 0; width: 100%; }
.pce-widget-frame { width: 100%; height: 42px; border: none; display: block; background: transparent; overflow: hidden; }
details { margin: 8px 0 12px; font-size: 13px; color: var(--muted); border: 1px solid var(--border); padding: 6px 10px; font-family: sans-serif; }
summary { cursor: pointer; user-select: none; }
details pre { white-space: pre-wrap; word-break: break-all; margin: 8px 0 0; font-size: 12px; }
body.hide-user .msg.user { display: none; }
body.hide-widgets .widget-box { display: none; }
@media (max-width: 600px) {
    body { font-size: 16px; line-height: 1.75; }
    .container { padding: 48px 16px 60px; }
}
</style>
</head>
<body>
<div class="toolbar">
    <button onclick="document.body.classList.toggle('hide-widgets')">显隐美化卡</button>
    <button onclick="document.body.classList.toggle('hide-user')">仅看角色</button>
    <button onclick="document.body.classList.toggle('dark')">日/夜</button>
</div>
<div class="container">
    <header>
        <h1>${escapeHtml(name2)}</h1>
        <div class="meta">存档日期：${dateStr} · 共 ${messages.length} 条记录</div>
    </header>
    <main>${bodyHtml}</main>
</div>
<script>
function bindFrameResize(f) {
    const sync = () => {
        try {
            const doc = f.contentWindow && f.contentWindow.document;
            if (!doc || !doc.body) return;
            doc.documentElement.style.height = 'auto';
            doc.body.style.height = 'auto';
            const h = Math.max(
                doc.body.scrollHeight || 0,
                doc.documentElement ? (doc.documentElement.scrollHeight || 0) : 0,
                doc.body.offsetHeight || 0
            );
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
                const ro = new ResizeObserver(sync);
                ro.observe(doc.body);
                if (doc.documentElement) ro.observe(doc.documentElement);
            }
            if (window.MutationObserver) {
                new MutationObserver(sync).observe(doc.body, { childList: true, subtree: true, attributes: true });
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

        downloadFile(`${name2}_${dateStr}.html`, fullHtml, 'text/html;charset=utf-8');
    }

    function exportAsMarkdown() {
        const { chat, name1, name2 } = SillyTavern.getContext();
        if (!chat || chat.length === 0) {
            toastr.warning('当前没有可导出的聊天记录');
            return;
        }
        const scannedTags = scanChatTags();
        const messages = chat.filter(m => !m.is_system);
        const dateStr = new Date().toISOString().slice(0, 10);

        const mdLines = [
            `# ${name2} - 聊天记录存档`,
            `> 存档日期：${dateStr} · 共 ${messages.length} 条记录`,
            ''
        ];

        messages.forEach(m => {
            const isUser = Boolean(m.is_user);
            const sender = m.name || (isUser ? name1 : name2);
            const { cleanText } = parseMessage(m.mes, true, scannedTags);
            const stripped = cleanText.replace(/__PCE_WIDGET_\d+__/g, '').trim();
            if (stripped) {
                mdLines.push(`### **${sender}**\n\n${stripped}\n\n---\n`);
            }
        });

        downloadFile(`${name2}_${dateStr}.md`, mdLines.join('\n'), 'text/markdown;charset=utf-8');
    }

    function renderTagManagerList(containerSelector) {
        const container = $(containerSelector);
        if (!container.length) return;
        const tags = scanChatTags();
        saveSettings();

        if (tags.length === 0) {
            container.html('<div style="opacity:0.6;font-size:12px;">当前会话未检测到特殊 XML 或 [伪XML] 标签</div>');
            return;
        }

        const topTags = tags.filter(t => t.isTopLevel);
        const renderList = topTags.length ? topTags : tags;
        const rows = [];
        const visited = new Set();

        const appendTagRow = (t, depth = 0) => {
            if (visited.has(t.key)) return;
            visited.add(t.key);

            const curAction = settings.tagActions[t.key] || 'keep';
            const regexHint = t.matchedRegex
                ? `<span style="color:#409eff;font-size:11px;margin-left:4px;" title="关联正则: ${escapeHtml(t.matchedRegex.scriptName)}">[关联: ${escapeHtml(t.matchedRegex.scriptName)}]</span>`
                : '';

            let childHint = '';
            if (t.children && t.children.length > 0 && curAction !== 'unwrap') {
                const childDisplays = t.children.map(c => c.display);
                const preview = childDisplays.slice(0, 2).join(', ') + (childDisplays.length > 2 ? ` 等${childDisplays.length}项` : '');
                childHint = `<span style="opacity:0.55;font-size:11px;margin-left:6px;" title="内部包含: ${escapeHtml(childDisplays.join(', '))}">含 ${escapeHtml(preview)}</span>`;
            }

            const indentStyle = depth > 0 ? `padding-left:${depth * 14}px;` : '';
            const prefixMark = depth > 0 ? '<span style="opacity:0.55;margin-right:3px;">↳</span>' : '';

            rows.push(`
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 0;${indentStyle}border-bottom:1px dashed var(--SmartThemeBorderColor);">
                <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;" title="${escapeHtml(t.display)}">
                    ${prefixMark}<code>${escapeHtml(t.display)}</code> <span style="opacity:0.65;">(${t.count}次)</span>${regexHint}${childHint}
                </div>
                <select class="text_pole pce-tag-action-sel" data-key="${escapeHtml(t.key)}" style="width:auto;min-width:136px;padding:2px 6px;font-size:12px;margin:0;flex-shrink:0;">
                    <option value="unwrap" ${curAction === 'unwrap' ? 'selected' : ''}>1. 仅去标签保留正文</option>
                    <option value="collapse" ${curAction === 'collapse' ? 'selected' : ''}>2. 折叠保留内容</option>
                    <option value="strip" ${curAction === 'strip' ? 'selected' : ''}>3. 彻底删除整块</option>
                    <option value="keep" ${curAction === 'keep' ? 'selected' : ''}>4. 保持原样</option>
                </select>
            </div>`);

            if (curAction === 'unwrap' && t.children && t.children.length > 0) {
                t.children.forEach(child => appendTagRow(child, depth + 1));
            }
        };

        renderList.forEach(t => appendTagRow(t, 0));
        const html = rows.join('');

        container.html(html);

        container.find('.pce-tag-action-sel').on('change', function () {
            const key = $(this).data('key');
            const val = $(this).val();
            settings.tagActions[key] = val;
            saveSettings();
            renderTagManagerList('#pce_panel_tag_list');
            renderTagManagerList('#pce_popup_tag_list');
        });
    }

    function renderRegexCheckboxes(containerSelector) {
        const container = $(containerSelector);
        if (!container.length) return;
        const scripts = getActiveRegexScripts();
        if (scripts.length === 0) {
            container.html('<div style="opacity:0.6;font-size:12px;">当前没有已启用的正则脚本</div>');
            return;
        }
        const html = scripts.map(s => {
            const scriptKey = s.id || `${s.scriptName}_${s.findRegex}`;
            const checked = settings.selectedRegexIds.includes(scriptKey) ? 'checked' : '';
            const isBeautify = /```html/i.test(s.replaceString || '');
            const tagBadge = isBeautify
                ? '<span style="color:#409eff;font-size:11px;">[美化]</span>'
                : '<span style="color:#e6a23c;font-size:11px;">[清洗]</span>';
            const preview = escapeHtml(s.findRegex.slice(0, 26)) + (s.findRegex.length > 26 ? '...' : '');
            return `
            <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;margin:4px 0;cursor:pointer;" title="${escapeHtml(s.findRegex)}">
                <input type="checkbox" class="pce-regex-cb" data-id="${escapeHtml(scriptKey)}" ${checked}>
                <span>[${s.scope}]${tagBadge} ${escapeHtml(s.scriptName || '未命名')} <code style="font-size:11px;opacity:0.65;">${preview}</code></span>
            </label>`;
        }).join('');
        container.html(html);

        container.find('.pce-regex-cb').on('change', function () {
            const id = $(this).data('id');
            if ($(this).is(':checked')) {
                if (!settings.selectedRegexIds.includes(id)) settings.selectedRegexIds.push(id);
            } else {
                settings.selectedRegexIds = settings.selectedRegexIds.filter(item => item !== id);
            }
            saveSettings();
            renderRegexCheckboxes('#pce_panel_regex_list');
            renderRegexCheckboxes('#pce_popup_regex_list');
        });
    }

    let resolvedExtTarget = { extensionName: EXT_PATH, global: false };

    async function checkRemoteVersion() {
        const statusEl = $('#pce_version_status');
        statusEl.text('正在检查远端 Git 提交...');
        try {
            const localRes = await fetch(`/scripts/extensions/${EXT_PATH}/manifest.json?t=${Date.now()}`);
            const localManifest = await localRes.json();
            const localVer = localManifest.version || '0.0.0';

            const candidates = [
                { extensionName: EXT_PATH, global: false },
                { extensionName: EXT_PATH, global: true },
                { extensionName: EXT_NAME, global: false },
                { extensionName: EXT_NAME, global: true }
            ];

            let verData = null;
            let lastErr = '';
            const headers = SillyTavern.getContext().getRequestHeaders();

            for (const cand of candidates) {
                try {
                    const verRes = await fetch('/api/extensions/version', {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(cand)
                    });
                    if (verRes.ok) {
                        verData = await verRes.json();
                        resolvedExtTarget = cand;
                        break;
                    }
                    lastErr = `${verRes.status}: ${await verRes.text()}`;
                } catch (e) {
                    lastErr = e.message || String(e);
                }
            }

            if (verData) {
                const shortCurrent = verData.currentCommitHash ? verData.currentCommitHash.slice(0, 7) : '';
                const shortLatest = verData.latestCommitHash ? verData.latestCommitHash.slice(0, 7) : '';

                if (verData.isUpToDate === false || (shortCurrent && shortLatest && shortCurrent !== shortLatest)) {
                    statusEl.html(`<span style="color:#e6a23c;">发现远端更新 (${shortCurrent} → ${shortLatest})</span>`);
                    $('#pce_update_now_btn').show();
                } else {
                    statusEl.html(`<span style="color:#67c23a;">已是最新 (v${localVer} · ${shortCurrent})</span>`);
                    $('#pce_update_now_btn').hide();
                }
                return;
            }

            console.warn('[PrettyChatExport] /api/extensions/version failed:', lastErr);
            const ghRes = await fetch(`https://raw.githubusercontent.com/hikorido/st-pretty-export/main/manifest.json?t=${Date.now()}`);
            if (ghRes.ok) {
                const ghManifest = await ghRes.json();
                const remoteVer = ghManifest.version || localVer;
                if (remoteVer !== localVer) {
                    statusEl.html(`<span style="color:#e6a23c;" title="${escapeAttr(lastErr)}">发现新版本 (v${localVer} → v${remoteVer})，请手动更新</span>`);
                } else {
                    statusEl.html(`<span style="color:#67c23a;" title="本地 Git 检查不可用: ${escapeAttr(lastErr)}">版本一致 (v${localVer})</span>`);
                }
                $('#pce_update_now_btn').hide();
                return;
            }

            throw new Error(lastErr || '检查更新失败');
        } catch (err) {
            console.warn('[PrettyChatExport] checkRemoteVersion error:', err);
            statusEl.html(`<span title="${escapeAttr(err.message || '')}">检查更新失败，请确认扩展是通过 Git 克隆安装的</span>`);
            $('#pce_update_now_btn').hide();
        }
    }

    async function triggerExtensionUpdate() {
        const btn = $('#pce_update_now_btn');
        btn.prop('disabled', true).text('更新中...');
        try {
            const res = await fetch('/api/extensions/update', {
                method: 'POST',
                headers: SillyTavern.getContext().getRequestHeaders(),
                body: JSON.stringify(resolvedExtTarget)
            });
            if (res.ok) {
                toastr.success('扩展更新成功，即将刷新页面...');
                setTimeout(() => location.reload(), 1000);
            } else {
                throw new Error(await res.text());
            }
        } catch (e) {
            toastr.error('自动更新失败，请在 Manage extensions 中手动更新');
            btn.prop('disabled', false).text('立即更新');
        }
    }

    function updateWandVisibility() {
        const wandBtn = $('#pretty_chat_export_btn');
        if (settings.showInWand) {
            if (!wandBtn.length) {
                const menuButton = `
                <div id="pretty_chat_export_btn" class="list-group-item flex-container flexGap5">
                    <div class="fa-solid fa-book-open extensionsMenuExtensionButton"></div>
                    <span>导出美化存档</span>
                </div>`;
                $('#extensionsMenu').append(menuButton);
                $('#pretty_chat_export_btn').on('click', showExportDialog);
            }
        } else {
            wandBtn.remove();
        }
    }

    function buildFilterControlsHtml(prefix) {
        return `
        <div style="margin-bottom:10px;">
            <div style="font-weight:bold;margin-bottom:4px;">1. HTML 美化组件处理方式（<code>\`\`\`html</code> 卡片）</div>
            <select id="${prefix}_widget_mode" class="text_pole">
                <option value="render" ${settings.htmlWidgetMode === 'render' ? 'selected' : ''}>1. 保留并渲染美化（导出后可正常显示卡片样式）</option>
                <option value="strip" ${settings.htmlWidgetMode === 'strip' ? 'selected' : ''}>2. 直接筛选掉（纯享小说文字版）</option>
            </select>
        </div>
        <div style="margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                <span style="font-weight:bold;">2. 会话标签扫描与独立策略（&lt;tag&gt; / [TAG]）</span>
                <button id="${prefix}_scan_tags" class="menu_button" style="padding:2px 8px;font-size:12px;white-space:nowrap;flex-shrink:0;">扫描标签</button>
            </div>
            <div id="${prefix}_tag_list" style="max-height:170px;overflow-y:auto;border:1px solid var(--SmartThemeBorderColor);padding:6px;border-radius:4px;"></div>
        </div>
        <div style="margin-bottom:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                <span style="font-weight:bold;">3. 同步应用当前启用的 Regex 规则</span>
                <button id="${prefix}_refresh_regex" class="menu_button" style="padding:2px 8px;font-size:12px;white-space:nowrap;flex-shrink:0;">刷新正则</button>
            </div>
            <div id="${prefix}_regex_list" style="max-height:140px;overflow-y:auto;border:1px solid var(--SmartThemeBorderColor);padding:6px;border-radius:4px;"></div>
        </div>`;
    }

    function bindFilterControlEvents(prefix) {
        $(`#${prefix}_widget_mode`).on('change', function () {
            settings.htmlWidgetMode = $(this).val();
            saveSettings();
            const other = prefix === 'pce_panel' ? 'pce_popup' : 'pce_panel';
            $(`#${other}_widget_mode`).val(settings.htmlWidgetMode);
        });

        $(`#${prefix}_scan_tags`).on('click', () => {
            renderTagManagerList(`#${prefix}_tag_list`);
        });

        $(`#${prefix}_refresh_regex`).on('click', () => {
            renderRegexCheckboxes(`#${prefix}_regex_list`);
        });

        renderTagManagerList(`#${prefix}_tag_list`);
        renderRegexCheckboxes(`#${prefix}_regex_list`);
    }

    function showExportDialog() {
        const html = `
        <div style="text-align:left;padding:6px;">
            <h3 style="margin-top:0;">导出美化存档</h3>
            ${buildFilterControlsHtml('pce_popup')}
            <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:14px;">
                <button id="pce_popup_md" class="menu_button">导出 Markdown</button>
                <button id="pce_popup_html" class="menu_button">导出单文件 HTML</button>
            </div>
        </div>`;

        context.callGenericPopup(html, context.POPUP_TYPE.TEXT, '', { okButton: '关闭' });

        setTimeout(() => {
            bindFilterControlEvents('pce_popup');
            $('#pce_popup_html').on('click', exportAsHtml);
            $('#pce_popup_md').on('click', exportAsMarkdown);
        }, 50);
    }

    function mountExtensionSettingsPanel() {
        const panelHtml = `
        <div id="pretty_chat_exporter_settings" class="extension_container">
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>Pretty Chat Exporter 导出设置</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content" style="padding:10px 4px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;padding:6px 8px;border:1px solid var(--SmartThemeBorderColor);border-radius:4px;">
                        <span id="pce_version_status" style="font-size:12px;">版本状态未检测</span>
                        <div style="display:flex;gap:6px;flex-shrink:0;">
                            <button id="pce_check_ver_btn" class="menu_button" style="padding:2px 8px;font-size:12px;white-space:nowrap;">检查更新</button>
                            <button id="pce_update_now_btn" class="menu_button" style="padding:2px 8px;font-size:12px;white-space:nowrap;display:none;">立即更新</button>
                        </div>
                    </div>

                    <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;margin-bottom:12px;cursor:pointer;">
                        <input type="checkbox" id="pce_show_in_wand" ${settings.showInWand ? 'checked' : ''}>
                        <span>在输入框左侧魔棒菜单中显示快捷导出按钮</span>
                    </label>

                    ${buildFilterControlsHtml('pce_panel')}

                    <div style="display:flex;gap:8px;margin-top:10px;">
                        <button id="pce_panel_md" class="menu_button" style="flex:1;">导出 Markdown</button>
                        <button id="pce_panel_html" class="menu_button" style="flex:1;">导出单文件 HTML</button>
                    </div>
                </div>
            </div>
        </div>`;

        $('#extensions_settings2').append(panelHtml);

        $('#pce_show_in_wand').on('change', function () {
            settings.showInWand = $(this).is(':checked');
            saveSettings();
            updateWandVisibility();
        });

        $('#pce_check_ver_btn').on('click', checkRemoteVersion);
        $('#pce_update_now_btn').on('click', triggerExtensionUpdate);
        $('#pce_panel_html').on('click', exportAsHtml);
        $('#pce_panel_md').on('click', exportAsMarkdown);

        bindFilterControlEvents('pce_panel');
        checkRemoteVersion();
    }

    mountExtensionSettingsPanel();
    updateWandVisibility();
});
