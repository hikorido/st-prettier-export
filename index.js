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
        ruleActions: {},
        selectedRegexIds: [],
        presetConfigs: {},
        exportIncludeUser: true
    };

    const context = SillyTavern.getContext();
    if (!context.extensionSettings[EXT_NAME]) {
        context.extensionSettings[EXT_NAME] = structuredClone(defaultSettings);
    }
    const settings = Object.assign({}, defaultSettings, context.extensionSettings[EXT_NAME]);
    settings.tagActions = Object.assign({}, defaultSettings.tagActions, settings.tagActions || {});
    settings.ruleActions = Object.assign({}, settings.ruleActions || {});
    settings.presetConfigs = Object.assign({}, settings.presetConfigs || {});
    context.extensionSettings[EXT_NAME] = settings;

    function saveSettings() {
        context.saveSettingsDebounced();
    }

    function getActivePresetInfo(ctx = SillyTavern.getContext()) {
        const name = ctx.chatCompletionSettings?.preset_settings_openai || '';
        const presetsObj = ctx.chatCompletionSettings?.presets || {};
        const existingNames = new Set(Object.keys(presetsObj));
        if (name) existingNames.add(name);
        return { name, existingNames };
    }

    function getBasePresetName(name) {
        return String(name || '')
            .replace(/[\s_-]*[vV]?\d+(?:\.\d+)*[a-zA-Z]?$/g, '')
            .replace(/[\s_-]*(?:\(\d+\)|\[\d+\]|测试|test|beta|alpha)$/gi, '')
            .trim()
            .toLowerCase();
    }

    function syncPresetConfigs() {
        const { name, existingNames } = getActivePresetInfo();
        let changed = false;

        if (name && !settings.presetConfigs[name]) {
            const baseName = getBasePresetName(name);
            let inherited = null;
            if (baseName) {
                const candidates = Object.entries(settings.presetConfigs)
                    .filter(([k]) => getBasePresetName(k) === baseName)
                    .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
                if (candidates.length > 0) {
                    inherited = candidates[0][1];
                }
            }
            settings.presetConfigs[name] = inherited
                ? {
                    ruleActions: Object.assign({}, inherited.ruleActions || {}),
                    tagActions: Object.assign({}, inherited.tagActions || {}),
                    updatedAt: Date.now()
                }
                : { ruleActions: {}, tagActions: {}, updatedAt: Date.now() };
            changed = true;
        } else if (name && settings.presetConfigs[name]) {
            settings.presetConfigs[name].updatedAt = Date.now();
        }

        if (existingNames.size > 0) {
            Object.keys(settings.presetConfigs).forEach(k => {
                if (!existingNames.has(k)) {
                    delete settings.presetConfigs[k];
                    changed = true;
                }
            });
        }

        if (changed) saveSettings();
        return name ? settings.presetConfigs[name] : null;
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

    function getRuleKey(s) {
        return String(s.id || `${s.scriptName}_${s.findRegex}`);
    }

    function isPromptOnlyOrDepthLimited(s) {
        const isBeautify = /```html/i.test(s.replaceString || '');
        if (isBeautify || s.markdownOnly === true) {
            return false;
        }
        return s.promptOnly === true;
    }

    function countRegexHits(regexStr, messages) {
        let hits = 0;
        try {
            const regex = parseRegexString(regexStr);
            messages.forEach(m => {
                const txt = m.mes || '';
                if (!txt) return;
                regex.lastIndex = 0;
                const matches = txt.match(regex);
                if (matches) hits += matches.length;
            });
        } catch (e) {
            return 0;
        }
        return hits;
    }

    function hasEffectiveDepthLimit(s) {
        const hasMin = s.minDepth !== null && s.minDepth !== undefined && s.minDepth !== '' && Number(s.minDepth) > 0;
        const hasMax = s.maxDepth !== null && s.maxDepth !== undefined && s.maxDepth !== '' && Number.isFinite(Number(s.maxDepth));
        return hasMin || hasMax;
    }

    function getCategorizedRegexScripts(messages = null) {
        const active = getActiveRegexScripts();
        const displayScripts = [];
        const ignoredScripts = [];

        active.forEach(s => {
            if (isPromptOnlyOrDepthLimited(s)) {
                ignoredScripts.push(s);
            } else {
                const hitCount = Array.isArray(messages) ? countRegexHits(s.findRegex, messages) : 0;
                displayScripts.push({
                    ...s,
                    ruleKey: getRuleKey(s),
                    isBeautify: /```html/i.test(s.replaceString || ''),
                    hasDepthLimit: hasEffectiveDepthLimit(s),
                    hitCount,
                    matchedTags: []
                });
            }
        });

        return { displayScripts, ignoredScripts };
    }

    function getRuleAction(script, presetCfg) {
        const key = script.ruleKey || getRuleKey(script);
        if (script.scope === '预设' && presetCfg && presetCfg.ruleActions && presetCfg.ruleActions[key]) {
            return presetCfg.ruleActions[key];
        }
        if (script.scope !== '预设' && settings.ruleActions[key]) {
            return settings.ruleActions[key];
        }
        if (Array.isArray(settings.selectedRegexIds) && settings.selectedRegexIds.includes(key)) {
            return 'apply';
        }
        if (!script.isBeautify && (script.hasDepthLimit || hasEffectiveDepthLimit(script))) {
            return 'keep';
        }
        return 'apply';
    }

    function setRuleAction(script, action, presetCfg) {
        const key = script.ruleKey || getRuleKey(script);
        if (script.scope === '预设' && presetCfg) {
            presetCfg.ruleActions[key] = action;
            presetCfg.updatedAt = Date.now();
        } else {
            settings.ruleActions[key] = action;
        }
    }

    function getTagAction(tagItem, presetCfg) {
        const key = tagItem.key;
        if (!tagItem.isUserOnly && presetCfg && presetCfg.tagActions && presetCfg.tagActions[key]) {
            return presetCfg.tagActions[key];
        }
        if (settings.tagActions[key]) {
            return settings.tagActions[key];
        }
        if (tagItem.type === 'raw_html') {
            return settings.htmlWidgetMode === 'strip' ? 'strip' : 'apply';
        }
        if (tagItem.type === 'comment') return 'strip';
        if (['content', 'story', 'text', 'output', 'response', 'novel', 'chapter', '本轮用户输入'].includes(tagItem.lower)) {
            return 'unwrap';
        }
        if (['recall', 'supplement'].includes(tagItem.lower)) {
            return 'strip';
        }
        return 'collapse';
    }

    function setTagAction(key, isUserOnly, action, presetCfg) {
        if (!isUserOnly && presetCfg) {
            presetCfg.tagActions[key] = action;
            presetCfg.updatedAt = Date.now();
        } else {
            settings.tagActions[key] = action;
        }
    }

    const IGNORED_HTML_TAGS = new Set([
        'br', 'hr', 'p', 'span', 'div', 'em', 'i', 'b', 'strong', 'u', 's',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'a', 'img',
        'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre', 'code', 'blockquote',
        'style', 'script', 'html', 'head', 'body', 'meta', 'link', 'title',
        'summary', 'svg', 'path', 'button', 'input', 'textarea', 'select', 'option', 'label',
        'statusplaceholderimpl'
    ]);

    function buildChatLayers(messages) {
        const layers = [];
        let currentLayer = null;
        let roundNum = 0;

        (messages || []).forEach(m => {
            const isUser = Boolean(m.is_user);
            if (isUser) {
                roundNum += 1;
                currentLayer = {
                    layerNum: roundNum,
                    isOpening: false,
                    label: `第 ${roundNum} 层`,
                    messages: [m]
                };
                layers.push(currentLayer);
            } else if (!currentLayer) {
                currentLayer = {
                    layerNum: 0,
                    isOpening: true,
                    label: '开场白',
                    messages: [m]
                };
                layers.push(currentLayer);
            } else {
                currentLayer.messages.push(m);
            }
        });

        const hasOpening = layers.length > 0 && layers[0].isOpening;
        const maxLayer = roundNum;
        const minLayer = hasOpening ? 0 : (maxLayer > 0 ? 1 : 0);
        return { layers, hasOpening, minLayer, maxLayer };
    }

    function scanChatState() {
        const { chat } = SillyTavern.getContext();
        const messages = Array.isArray(chat) ? chat.filter(m => !m.is_system) : [];
        const layerInfo = buildChatLayers(messages);
        const presetCfg = syncPresetConfigs();
        const { displayScripts, ignoredScripts } = getCategorizedRegexScripts(messages);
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
                    userCount: 0,
                    aiCount: 0,
                    isUserOnly: false,
                    matchedRegex: null,
                    isTopLevel: false,
                    children: []
                });
            }
            return tagMap.get(key);
        };

        messages.forEach(m => {
            const isUser = Boolean(m.is_user);
            const rawMes = m.mes || '';
            const rawHtmlMatches = rawMes.match(/```html\s*[\s\S]*?```/gi);
            if (rawHtmlMatches && rawHtmlMatches.length > 0) {
                const rawItem = ensureTag('raw_html', 'html', '原文自带 HTML 代码块');
                if (rawItem) {
                    rawItem.count += rawHtmlMatches.length;
                    if (isUser) {
                        rawItem.userCount += rawHtmlMatches.length;
                    } else {
                        rawItem.aiCount += rawHtmlMatches.length;
                    }
                    topLevelKeys.add(rawItem.key);
                }
            }

            let text = rawMes.replace(/```[\s\S]*?```/g, s => ' '.repeat(s.length));
            const spans = [];

            const recordCount = (item) => {
                item.count += 1;
                if (isUser) {
                    item.userCount += 1;
                } else {
                    item.aiCount += 1;
                }
            };

            text = text.replace(/<!--[\s\S]*?-->/g, (matched, offset) => {
                const item = ensureTag('comment', 'html', '<!-- 注释/草稿 -->');
                if (item) {
                    recordCount(item);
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
                                    recordCount(item);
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
                                    recordCount(item);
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
            item.isUserOnly = item.userCount > 0 && item.aiCount === 0;
            const cSet = childKeyMap.get(item.key);
            if (cSet) {
                item.children = Array.from(cSet).map(k => tagMap.get(k)).filter(Boolean);
            }

            if (item.type !== 'comment' && item.type !== 'raw_html') {
                const nameEsc = escapeRegExp(item.name);
                const patternCheck = item.type === 'angle'
                    ? new RegExp(`<\\s*${nameEsc}\\b`, 'i')
                    : new RegExp(`\\\\?\\[\\s*${nameEsc}\\b`, 'i');

                const matched = displayScripts.find(s => patternCheck.test(s.findRegex));
                if (matched) {
                    item.matchedRegex = matched;
                    matched.matchedTags.push(item);
                }
            }

            if (!item.matchedRegex) {
                const action = getTagAction(item, presetCfg);
                setTagAction(item.key, item.isUserOnly, action, presetCfg);
            }
        });

        displayScripts.forEach(s => {
            const action = getRuleAction(s, presetCfg);
            setRuleAction(s, action, presetCfg);
        });

        return {
            tags: Array.from(tagMap.values()).sort((a, b) => b.count - a.count),
            displayScripts,
            ignoredScripts,
            presetCfg,
            layerInfo
        };
    }

    function parseRegexString(regexStr) {
        const match = regexStr.match(/^\/([\s\S]+)\/([gimsuy]*)$/);
        if (match) {
            return new RegExp(match[1], match[2].includes('g') ? match[2] : match[2] + 'g');
        }
        return new RegExp(regexStr, 'g');
    }

    function extractHtmlWidgets(text, widgetsOut, mode = 'apply', collapsedBlocks = null, isMarkdownExport = false) {
        if (mode === 'keep') return text;
        return text.replace(/```html\s*([\s\S]*?)```/gi, (matched, htmlCode) => {
            if (mode === 'apply') {
                const idx = widgetsOut.length;
                widgetsOut.push(htmlCode.trim());
                return `\n\n__PCE_WIDGET_${idx}__\n\n`;
            }
            if (mode === 'collapse' && collapsedBlocks && !isMarkdownExport && matched.trim()) {
                collapsedBlocks.push({
                    title: 'HTML 代码块',
                    content: escapeHtml(matched.trim())
                });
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

    function parseMessage(rawText, isMarkdownExport = false, scanState = null) {
        let text = rawText || '';
        const collapsedBlocks = [];
        const widgets = [];
        const { tags = [], displayScripts = [], presetCfg = null } = scanState || {};

        text = text.replace(/<StatusPlaceHolderImpl\s*\/?>/gi, '');
        const rawHtmlItem = tags.find(item => item.type === 'raw_html');
        const rawHtmlAction = rawHtmlItem ? getTagAction(rawHtmlItem, presetCfg) : 'apply';
        text = extractHtmlWidgets(text, widgets, rawHtmlAction, collapsedBlocks, isMarkdownExport);

        const standaloneTags = tags.filter(item => !item.matchedRegex && item.type !== 'raw_html');

        standaloneTags.forEach(item => {
            const action = getTagAction(item, presetCfg);
            if (action === 'unwrap' || action === 'strip') {
                text = applySingleTagRule(text, item, action, collapsedBlocks, isMarkdownExport);
            }
        });

        displayScripts.forEach(script => {
            const action = getRuleAction(script, presetCfg);
            if (action === 'keep') return;

            if (action === 'unwrap') {
                if (script.matchedTags && script.matchedTags.length > 0) {
                    script.matchedTags.forEach(tagItem => {
                        text = applySingleTagRule(text, tagItem, 'unwrap', collapsedBlocks, isMarkdownExport);
                    });
                }
                return;
            }

            try {
                const regex = parseRegexString(script.findRegex);
                const replaceStr = script.replaceString || '';

                if (action === 'strip') {
                    text = text.replace(regex, '');
                    if (script.matchedTags && script.matchedTags.length > 0) {
                        script.matchedTags.forEach(tagItem => {
                            text = applySingleTagRule(text, tagItem, 'strip', collapsedBlocks, isMarkdownExport);
                        });
                    }
                    return;
                }

                if (action === 'collapse') {
                    text = text.replace(regex, (matched) => {
                        if (!isMarkdownExport && matched.trim()) {
                            collapsedBlocks.push({
                                title: `正则折叠：${escapeHtml(script.scriptName || '未命名规则')}`,
                                content: escapeHtml(matched.trim())
                            });
                        }
                        return '';
                    });
                    return;
                }

                text = text.replace(regex, (...args) => {
                    const matched = args[0];
                    if (script.isBeautify) {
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

                text = extractHtmlWidgets(text, widgets, 'apply', collapsedBlocks, isMarkdownExport);
            } catch (e) {
                console.warn('[PrettyChatExport] Regex parse error:', script.scriptName, e);
            }
        });

        standaloneTags.forEach(item => {
            const action = getTagAction(item, presetCfg);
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
                return `<div class="widget-box"><iframe class="pce-widget-frame" sandbox="allow-scripts allow-same-origin allow-modals" srcdoc="${escapeAttr(widgetHtml)}"></iframe></div>`;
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

    const exportRangeState = {
        chatKey: null,
        fromLayer: 0,
        toLayer: 0
    };

    function getChatKey(ctx = SillyTavern.getContext()) {
        return `${ctx.characterId ?? ''}_${ctx.groupId ?? ''}_${ctx.chatId ?? ''}`;
    }

    function syncExportRangeWithChat(layerInfo) {
        const key = getChatKey();
        const { minLayer, maxLayer } = layerInfo;
        if (exportRangeState.chatKey !== key) {
            exportRangeState.chatKey = key;
            exportRangeState.fromLayer = minLayer;
            exportRangeState.toLayer = maxLayer;
        } else {
            if (exportRangeState.fromLayer === null || exportRangeState.fromLayer < minLayer || exportRangeState.fromLayer > maxLayer) {
                exportRangeState.fromLayer = minLayer;
            }
            if (exportRangeState.toLayer === null || exportRangeState.toLayer > maxLayer || exportRangeState.toLayer < minLayer) {
                exportRangeState.toLayer = maxLayer;
            }
            if (exportRangeState.fromLayer > exportRangeState.toLayer) {
                exportRangeState.fromLayer = minLayer;
                exportRangeState.toLayer = maxLayer;
            }
        }
        return { ...exportRangeState };
    }

    function getExportLayers(scanState) {
        const { layerInfo } = scanState;
        const { fromLayer, toLayer } = syncExportRangeWithChat(layerInfo);
        const includeUser = settings.exportIncludeUser !== false;
        const selectedLayers = layerInfo.layers
            .filter(l => l.layerNum >= fromLayer && l.layerNum <= toLayer)
            .map(l => ({
                ...l,
                messages: includeUser ? l.messages : l.messages.filter(m => !m.is_user)
            }))
            .filter(l => l.messages.length > 0);
        return { selectedLayers, fromLayer, toLayer, includeUser };
    }

    function buildRangeLabel(selectedLayers) {
        if (!selectedLayers.length) return '0 层';
        const first = selectedLayers[0];
        const last = selectedLayers[selectedLayers.length - 1];
        if (first.isOpening && selectedLayers.length === 1) return '开场白';
        const startText = first.isOpening ? '开场白' : `第 ${first.layerNum} 层`;
        const endText = last.isOpening ? '开场白' : `第 ${last.layerNum} 层`;
        return startText === endText ? startText : `${startText} – ${endText}`;
    }

    function exportAsHtml() {
        const { chat, name1, name2 } = SillyTavern.getContext();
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

        selectedLayers.forEach(layer => {
            const msgsHtml = layer.messages.map(m => {
                const isUser = Boolean(m.is_user);
                const sender = escapeHtml(m.name || (isUser ? name1 : name2));
                const { cleanText, collapsedBlocks, widgets } = parseMessage(m.mes, false, scanState);

                const detailsHtml = collapsedBlocks.map(b =>
                    `<details><summary>${b.title}</summary><pre>${b.content}</pre></details>`
                ).join('');

                const contentHtml = formatContentWithWidgets(cleanText, widgets);
                if (!detailsHtml && !contentHtml) return '';
                exportedMsgCount += 1;

                return `
                <article class="msg ${isUser ? 'user' : 'char'}">
                    <div class="role">${sender}</div>
                    ${detailsHtml}
                    <div class="content">${contentHtml}</div>
                </article>`;
            }).filter(Boolean).join('\n');

            if (msgsHtml) {
                const turnLabel = layer.isOpening ? '开场白' : `第 ${layer.layerNum} 层`;
                renderedTurns.push({
                    layerNum: layer.layerNum,
                    isOpening: layer.isOpening,
                    html: `<section class="turn" id="layer-${layer.layerNum}"><div class="turn-divider"><span>${escapeHtml(turnLabel)}</span></div>${msgsHtml}</section>`
                });
            }
        });

        if (renderedTurns.length === 0) {
            toastr.warning('过滤后没有可导出的内容');
            return;
        }

        const tocItems = [];
        const openingTurn = renderedTurns.find(t => t.isOpening);
        if (openingTurn) {
            tocItems.push({ id: `layer-${openingTurn.layerNum}`, label: '开场白' });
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
            tocItems.push({ id: `layer-${first}`, label });
        });

        const tocLinksHtml = tocItems.map(item =>
            `<a class="toc-item" href="#${item.id}">${escapeHtml(item.label)}</a>`
        ).join('');

        const bodyHtml = renderedTurns.map(t => t.html).join('\n');
        const rangeText = buildRangeLabel(selectedLayers);

        const fullHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(name2)} - 聊天存档</title>
<style>
:root { --bg: #ffffff; --text: #1a1a1a; --muted: #666666; --border: #e0e0e0; --user-bg: #f6f6f6; --drawer-bg: rgba(255,255,255,0.97); }
body.dark { --bg: #141414; --text: #e2e2e2; --muted: #888888; --border: #2e2e2e; --user-bg: #1e1e1e; --drawer-bg: rgba(20,20,20,0.97); }
body { margin: 0; background: var(--bg); color: var(--text); font-family: "KingHwaOldSong", "Noto Serif SC", "Songti SC", serif; line-height: 1.85; font-size: 17px; transition: background 0.2s, color 0.2s; }
.toc-toggle { position: fixed; top: 14px; left: 16px; z-index: 120; background: var(--bg); color: var(--text); border: 1px solid var(--border); width: 32px; height: 28px; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 4px; padding: 0; cursor: pointer; }
.toc-toggle span { display: block; width: 14px; height: 1.5px; background: var(--text); }
.toc-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.18); z-index: 110; opacity: 0; pointer-events: none; transition: opacity 0.2s; }
body.toc-open .toc-backdrop { opacity: 1; pointer-events: auto; }
.toc-drawer { position: fixed; top: 0; left: 0; bottom: 0; width: 220px; max-width: 76vw; background: var(--drawer-bg); border-right: 1px solid var(--border); z-index: 130; transform: translateX(-100%); transition: transform 0.2s ease; display: flex; flex-direction: column; font-family: sans-serif; }
body.toc-open .toc-drawer { transform: translateX(0); }
.toc-header { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-bottom: 1px solid var(--border); font-size: 13px; color: var(--muted); }
.toc-close { background: none; border: none; color: var(--text); font-size: 18px; line-height: 1; cursor: pointer; padding: 0 4px; }
.toc-list { overflow-y: auto; padding: 8px 0; flex: 1; }
.toc-item { display: block; padding: 8px 16px; color: var(--text); text-decoration: none; font-size: 13px; border-bottom: 1px solid transparent; }
.toc-item:hover { background: var(--user-bg); }
.toolbar { position: fixed; top: 14px; right: 16px; display: flex; gap: 8px; z-index: 100; }
.toolbar button { background: var(--bg); color: var(--text); border: 1px solid var(--border); padding: 4px 10px; font-size: 12px; cursor: pointer; font-family: sans-serif; }
.container { max-width: 680px; margin: 0 auto; padding: 56px 20px 80px; }
header { border-bottom: 1px solid var(--text); padding-bottom: 16px; margin-bottom: 40px; }
header h1 { margin: 0 0 6px; font-size: 24px; font-weight: normal; }
.meta { font-size: 12px; color: var(--muted); font-family: sans-serif; }
.turn { scroll-margin-top: 56px; }
.turn + .turn { margin-top: 28px; }
.turn-divider { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; color: var(--muted); font-size: 11px; font-family: sans-serif; letter-spacing: 0.08em; }
.turn-divider::before, .turn-divider::after { content: ""; flex: 1; height: 1px; background: var(--border); }
.msg { margin-bottom: 24px; }
.msg:last-child { margin-bottom: 0; }
.role { font-size: 12px; letter-spacing: 0.08em; color: var(--muted); margin-bottom: 8px; font-family: sans-serif; font-weight: 600; }
.msg.user { background: var(--user-bg); padding: 16px 20px; border-left: 2px solid var(--text); }
.content p { margin: 0 0 1em; }
.content p:last-child { margin-bottom: 0; }
.widget-box { margin: 10px 0; width: 100%; }
.pce-widget-frame { width: 100%; height: 42px; border: none; display: block; background: transparent; }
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
<button class="toc-toggle" aria-label="打开目录" onclick="document.body.classList.toggle('toc-open')"><span></span><span></span><span></span></button>
<div class="toc-backdrop" onclick="document.body.classList.remove('toc-open')"></div>
<aside class="toc-drawer" aria-label="层数目录">
    <div class="toc-header">
        <span>目录 · ${escapeHtml(rangeText)}</span>
        <button class="toc-close" aria-label="关闭目录" onclick="document.body.classList.remove('toc-open')">&times;</button>
    </div>
    <nav class="toc-list">${tocLinksHtml}</nav>
</aside>
<div class="toolbar">
    <button onclick="document.body.classList.toggle('hide-widgets')">显隐美化卡</button>
    ${includeUser ? '<button onclick="document.body.classList.toggle(\'hide-user\')">仅看角色</button>' : ''}
    <button onclick="document.body.classList.toggle('dark')">日/夜</button>
</div>
<div class="container">
    <header>
        <h1>${escapeHtml(name2)}</h1>
        <div class="meta">存档日期：${dateStr} · ${escapeHtml(rangeText)} · 共 ${exportedMsgCount} 条记录</div>
    </header>
    <main>${bodyHtml}</main>
</div>
<script>
document.querySelectorAll('.toc-item').forEach(link => {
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
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') document.body.classList.remove('toc-open');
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

        downloadFile(`${name2}_${dateStr}.html`, fullHtml, 'text/html;charset=utf-8');
    }

    function exportAsMarkdown() {
        const { chat, name1, name2 } = SillyTavern.getContext();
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
        const dateStr = new Date().toISOString().slice(0, 10);
        const bodyMd = [];
        let exportedMsgCount = 0;

        selectedLayers.forEach(layer => {
            layer.messages.forEach(m => {
                const isUser = Boolean(m.is_user);
                const sender = m.name || (isUser ? name1 : name2);
                const { cleanText } = parseMessage(m.mes, true, scanState);
                const stripped = cleanText.replace(/__PCE_WIDGET_\d+__/g, '').trim();
                if (stripped) {
                    exportedMsgCount += 1;
                    bodyMd.push(`### **${sender}**\n\n${stripped}\n\n---\n`);
                }
            });
        });

        if (bodyMd.length === 0) {
            toastr.warning('过滤后没有可导出的内容');
            return;
        }

        const rangeText = buildRangeLabel(selectedLayers);
        const mdLines = [
            `# ${name2} - 聊天记录存档`,
            `> 存档日期：${dateStr} · ${rangeText} · 共 ${exportedMsgCount} 条记录`,
            '',
            ...bodyMd
        ];

        downloadFile(`${name2}_${dateStr}.md`, mdLines.join('\n'), 'text/markdown;charset=utf-8');
    }

    function syncLayerInputsUI(layerInfo) {
        const range = syncExportRangeWithChat(layerInfo);
        const { hasOpening, minLayer, maxLayer } = layerInfo;
        const summaryText = maxLayer > 0
            ? `共 ${maxLayer} 层${hasOpening ? '（0 = 开场白）' : ''}`
            : (hasOpening ? '仅含开场白 (0)' : '暂无记录');

        ['pce_panel', 'pce_popup'].forEach(prefix => {
            const $from = $(`#${prefix}_from_layer`);
            const $to = $(`#${prefix}_to_layer`);
            const $sum = $(`#${prefix}_layer_summary`);
            if ($from.length) {
                $from.attr('min', minLayer).attr('max', maxLayer).val(range.fromLayer);
            }
            if ($to.length) {
                $to.attr('min', minLayer).attr('max', maxLayer).val(range.toLayer);
            }
            if ($sum.length) {
                $sum.text(summaryText);
            }
        });
    }

    function renderUnifiedRulesList(containerSelector) {
        const container = $(containerSelector);
        if (!container.length) return;
        const { tags, displayScripts, ignoredScripts, presetCfg, layerInfo } = scanChatState();
        const { name: activePresetName } = getActivePresetInfo();
        saveSettings();
        syncLayerInputsUI(layerInfo);

        const standaloneTags = tags.filter(t => !t.matchedRegex);
        const userOnlyTags = standaloneTags.filter(t => t.isUserOnly && t.type !== 'raw_html');
        const otherTags = standaloneTags.filter(t => !t.isUserOnly || t.type === 'raw_html');

        const presetScripts = displayScripts.filter(s => s.scope === '预设');
        const charAndGlobalScripts = displayScripts.filter(s => s.scope !== '预设');

        const buildTagRowHtml = (t, depth = 0) => {
            const curAction = getTagAction(t, presetCfg);
            let childHint = '';
            if (t.children && t.children.length > 0 && curAction !== 'unwrap') {
                const childDisplays = t.children.map(c => c.display);
                const preview = childDisplays.slice(0, 2).join(', ') + (childDisplays.length > 2 ? ` 等${childDisplays.length}项` : '');
                childHint = `<span style="opacity:0.55;font-size:11px;margin-left:6px;" title="内部包含: ${escapeHtml(childDisplays.join(', '))}">含 ${escapeHtml(preview)}</span>`;
            }

            const indentStyle = depth > 0 ? `padding-left:${depth * 14}px;` : '';
            const prefixMark = depth > 0 ? '<span style="opacity:0.55;margin-right:3px;">↳</span>' : '';

            const optionsHtml = t.type === 'raw_html'
                ? `
                    <option value="apply" ${curAction === 'apply' ? 'selected' : ''}>应用美化渲染</option>
                    <option value="collapse" ${curAction === 'collapse' ? 'selected' : ''}>折叠原文内容</option>
                    <option value="strip" ${curAction === 'strip' ? 'selected' : ''}>彻底删除整块</option>
                    <option value="keep" ${curAction === 'keep' ? 'selected' : ''}>保持原样（代码块）</option>
                  `
                : `
                    <option value="unwrap" ${curAction === 'unwrap' ? 'selected' : ''}>1. 仅去标签保留正文</option>
                    <option value="collapse" ${curAction === 'collapse' ? 'selected' : ''}>2. 折叠保留内容</option>
                    <option value="strip" ${curAction === 'strip' ? 'selected' : ''}>3. 彻底删除整块</option>
                    <option value="keep" ${curAction === 'keep' ? 'selected' : ''}>4. 保持原样</option>
                  `;

            return `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;${indentStyle}border-bottom:1px dashed var(--SmartThemeBorderColor);">
                <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;" title="${escapeHtml(t.display)}">
                    ${prefixMark}<code>${escapeHtml(t.display)}</code> <span style="opacity:0.65;font-size:12px;">(${t.count}次)</span>${childHint}
                </div>
                <select class="text_pole pce-tag-action-sel" data-key="${escapeHtml(t.key)}" data-user-only="${t.isUserOnly ? '1' : '0'}" style="width:auto;min-width:142px;padding:3px 6px;font-size:13px;margin:0;flex-shrink:0;">
                    ${optionsHtml}
                </select>
            </div>`;
        };

        const buildTagTreeHtml = (tagList) => {
            if (tagList.length === 0) return '';
            const topTags = tagList.filter(t => t.isTopLevel);
            const renderList = topTags.length ? topTags : tagList;
            const rows = [];
            const visited = new Set();

            const appendTagRow = (t, depth = 0) => {
                if (visited.has(t.key)) return;
                visited.add(t.key);
                rows.push(buildTagRowHtml(t, depth));
                const curAction = getTagAction(t, presetCfg);
                if (curAction === 'unwrap' && t.children && t.children.length > 0) {
                    t.children.forEach(child => {
                        if (tagList.some(item => item.key === child.key)) {
                            appendTagRow(child, depth + 1);
                        }
                    });
                }
            };

            renderList.forEach(t => appendTagRow(t, 0));
            return rows.join('');
        };

        const buildRuleRowHtml = (s, showScope = false) => {
            const curAction = getRuleAction(s, presetCfg);
            const scopeTag = showScope ? `<span style="opacity:0.75;font-size:11px;">[${s.scope}]</span>` : '';
            const typeBadge = s.isBeautify
                ? '<span style="color:#409eff;font-size:11px;">[美化]</span>'
                : '<span style="color:#e6a23c;font-size:11px;">[清洗]</span>';
            const depthBadge = s.hasDepthLimit
                ? '<span style="opacity:0.65;font-size:11px;margin-left:3px;" title="该规则设置了楼层深度限制，默认跳过">[限楼层]</span>'
                : '';
            const tagBadge = s.matchedTags && s.matchedTags.length > 0
                ? `<span style="opacity:0.75;font-size:11px;margin-left:4px;">(${escapeHtml(s.matchedTags.map(t => t.display).join(', '))})</span>`
                : '';
            const hitHint = s.hitCount > 0
                ? `<span style="color:#67c23a;font-size:11px;margin-left:4px;">命中 ${s.hitCount} 次</span>`
                : '<span style="opacity:0.45;font-size:11px;margin-left:4px;">当前会话未扫描到</span>';

            const hasMatchedTags = s.matchedTags && s.matchedTags.length > 0;
            const optionsHtml = s.isBeautify
                ? `
                    <option value="apply" ${curAction === 'apply' ? 'selected' : ''}>应用美化渲染</option>
                    <option value="collapse" ${curAction === 'collapse' ? 'selected' : ''}>折叠原文内容</option>
                    <option value="strip" ${curAction === 'strip' ? 'selected' : ''}>彻底删除整块</option>
                    ${hasMatchedTags ? `<option value="unwrap" ${curAction === 'unwrap' ? 'selected' : ''}>仅去标签保留正文</option>` : ''}
                    <option value="keep" ${curAction === 'keep' ? 'selected' : ''}>保持原样（跳过）</option>
                  `
                : `
                    <option value="apply" ${curAction === 'apply' ? 'selected' : ''}>按正则剥离/折叠</option>
                    <option value="strip" ${curAction === 'strip' ? 'selected' : ''}>彻底删除整块</option>
                    ${hasMatchedTags ? `<option value="unwrap" ${curAction === 'unwrap' ? 'selected' : ''}>仅去标签保留正文</option>` : ''}
                    <option value="keep" ${curAction === 'keep' ? 'selected' : ''}>保持原样（跳过）</option>
                  `;

            return `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;border-bottom:1px dashed var(--SmartThemeBorderColor);">
                <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;" title="${escapeHtml(s.findRegex)}">
                    ${scopeTag}${typeBadge}${depthBadge} <span>${escapeHtml(s.scriptName || '未命名')}</span>${tagBadge}${hitHint}
                </div>
                <select class="text_pole pce-rule-action-sel" data-key="${escapeHtml(s.ruleKey)}" data-scope="${escapeHtml(s.scope)}" style="width:auto;min-width:142px;padding:3px 6px;font-size:13px;margin:0;flex-shrink:0;">
                    ${optionsHtml}
                </select>
            </div>`;
        };

        const sortScriptsByHit = (arr) => [...arr].sort((a, b) => (b.hitCount > 0 ? 1 : 0) - (a.hitCount > 0 ? 1 : 0) || b.hitCount - a.hitCount);

        const buildGroupHtml = (title, count, bodyHtml, openByDefault = true, badge = '') => {
            if (!bodyHtml) return '';
            return `
            <details ${openByDefault ? 'open' : ''} style="border:1px solid var(--SmartThemeBorderColor);border-radius:6px;padding:6px 10px;">
                <summary style="cursor:pointer;font-size:13px;font-weight:bold;user-select:none;padding:2px 0;">
                    ${escapeHtml(title)} <span style="opacity:0.65;font-weight:normal;">(${count})</span>${badge}
                </summary>
                <div style="margin-top:6px;">${bodyHtml}</div>
            </details>`;
        };

        const sections = [];

        if (userOnlyTags.length > 0) {
            sections.push(buildGroupHtml(
                '用户输入专属标签（仅 User 消息）',
                userOnlyTags.length,
                buildTagTreeHtml(userOnlyTags),
                true
            ));
        }

        if (presetScripts.length > 0) {
            const presetTitle = activePresetName ? `当前预设规则：${activePresetName}` : '当前预设规则';
            const presetBody = sortScriptsByHit(presetScripts).map(s => buildRuleRowHtml(s, false)).join('');
            const presetBadge = activePresetName ? '<span style="font-size:11px;font-weight:normal;color:#67c23a;margin-left:6px;">独立配置</span>' : '';
            sections.push(buildGroupHtml(presetTitle, presetScripts.length, presetBody, true, presetBadge));
        }

        if (charAndGlobalScripts.length > 0) {
            const cgBody = sortScriptsByHit(charAndGlobalScripts).map(s => buildRuleRowHtml(s, true)).join('');
            sections.push(buildGroupHtml('角色卡 & 全局正则规则', charAndGlobalScripts.length, cgBody, true));
        }

        if (otherTags.length > 0) {
            sections.push(buildGroupHtml(
                '其它会话标签（未关联正则）',
                otherTags.length,
                buildTagTreeHtml(otherTags),
                true
            ));
        }

        if (ignoredScripts.length > 0) {
            const ignoredNames = ignoredScripts.map(s => `[${s.scope}] ${s.scriptName || '未命名'}`).join('、');
            sections.push(`
            <details style="margin-top:4px;opacity:0.7;font-size:11px;">
                <summary style="cursor:pointer;user-select:none;">已自动忽略 ${ignoredScripts.length} 条仅提示词/楼层深度限制正则（如不发送远端楼层）</summary>
                <div style="padding:4px 8px;line-height:1.5;">${escapeHtml(ignoredNames)}</div>
            </details>`);
        }

        if (sections.length === 0) {
            container.html('<div style="opacity:0.6;font-size:12px;">当前会话未检测到特殊标签，也没有已启用的导出相关正则</div>');
            return;
        }

        container.html(sections.join(''));

        container.find('.pce-tag-action-sel').on('change', function () {
            const key = $(this).data('key');
            const isUserOnly = String($(this).data('user-only')) === '1';
            const val = $(this).val();
            const curPresetCfg = syncPresetConfigs();
            setTagAction(key, isUserOnly, val, curPresetCfg);
            saveSettings();
            renderUnifiedRulesList('#pce_panel_rules_list');
            renderUnifiedRulesList('#pce_popup_rules_list');
        });

        container.find('.pce-rule-action-sel').on('change', function () {
            const key = $(this).data('key');
            const scope = $(this).data('scope');
            const val = $(this).val();
            const curPresetCfg = syncPresetConfigs();
            setRuleAction({ ruleKey: key, scope }, val, curPresetCfg);
            saveSettings();
            renderUnifiedRulesList('#pce_panel_rules_list');
            renderUnifiedRulesList('#pce_popup_rules_list');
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
        const includeUser = settings.exportIncludeUser !== false;
        return `
        <div style="margin-bottom:12px;padding:8px 10px;border:1px solid var(--SmartThemeBorderColor);border-radius:6px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <span style="font-weight:bold;">导出范围与内容</span>
                <span id="${prefix}_layer_summary" style="font-size:12px;opacity:0.7;"></span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;font-size:13px;">
                <span>第</span>
                <input type="number" id="${prefix}_from_layer" class="text_pole" style="width:68px;padding:3px 6px;margin:0;text-align:center;" min="0" value="0">
                <span>层 至 第</span>
                <input type="number" id="${prefix}_to_layer" class="text_pole" style="width:68px;padding:3px 6px;margin:0;text-align:center;" min="0" value="0">
                <span>层</span>
            </div>
            <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;">
                <input type="checkbox" id="${prefix}_include_user" ${includeUser ? 'checked' : ''}>
                <span>导出用户消息（User）</span>
            </label>
        </div>
        <div style="margin-bottom:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
                <span style="font-weight:bold;">会话内容过滤与美化规则</span>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                    <button id="${prefix}_toggle_novel" class="menu_button" style="padding:2px 8px;font-size:12px;white-space:nowrap;" title="一键将所有美化组件设为彻底删除或恢复渲染">纯享文字</button>
                    <button id="${prefix}_scan_rules" class="menu_button" style="padding:2px 8px;font-size:12px;white-space:nowrap;">扫描 / 刷新</button>
                </div>
            </div>
            <div id="${prefix}_rules_list" style="display:flex;flex-direction:column;gap:8px;"></div>
        </div>`;
    }

    function bindFilterControlEvents(prefix) {
        const updateLayerInput = () => {
            const { layerInfo } = scanChatState();
            const { minLayer, maxLayer } = layerInfo;
            let fromVal = parseInt($(`#${prefix}_from_layer`).val(), 10);
            let toVal = parseInt($(`#${prefix}_to_layer`).val(), 10);
            if (Number.isNaN(fromVal)) fromVal = minLayer;
            if (Number.isNaN(toVal)) toVal = maxLayer;
            fromVal = Math.max(minLayer, Math.min(maxLayer, fromVal));
            toVal = Math.max(minLayer, Math.min(maxLayer, toVal));
            if (fromVal > toVal) {
                toVal = fromVal;
            }
            exportRangeState.chatKey = getChatKey();
            exportRangeState.fromLayer = fromVal;
            exportRangeState.toLayer = toVal;
            syncLayerInputsUI(layerInfo);
        };

        $(`#${prefix}_from_layer, #${prefix}_to_layer`).on('change', updateLayerInput);

        $(`#${prefix}_include_user`).on('change', function () {
            settings.exportIncludeUser = $(this).is(':checked');
            saveSettings();
            const other = prefix === 'pce_panel' ? 'pce_popup' : 'pce_panel';
            $(`#${other}_include_user`).prop('checked', settings.exportIncludeUser);
        });

        $(`#${prefix}_toggle_novel`).on('click', () => {
            const { tags, displayScripts, presetCfg } = scanChatState();
            const beautifyScripts = displayScripts.filter(s => s.isBeautify);
            const rawHtmlItem = tags.find(t => t.type === 'raw_html');

            const allStripped = beautifyScripts.every(s => getRuleAction(s, presetCfg) === 'strip')
                && (!rawHtmlItem || getTagAction(rawHtmlItem, presetCfg) === 'strip');
            const targetAction = allStripped ? 'apply' : 'strip';

            beautifyScripts.forEach(s => setRuleAction(s, targetAction, presetCfg));
            if (rawHtmlItem) {
                setTagAction(rawHtmlItem.key, rawHtmlItem.isUserOnly, targetAction, presetCfg);
            }
            saveSettings();
            renderUnifiedRulesList('#pce_panel_rules_list');
            renderUnifiedRulesList('#pce_popup_rules_list');
            toastr.info(targetAction === 'strip' ? '已将所有美化组件设为彻底删除（纯享文字）' : '已恢复所有美化组件渲染');
        });

        $(`#${prefix}_scan_rules`).on('click', () => {
            renderUnifiedRulesList(`#${prefix}_rules_list`);
        });

        renderUnifiedRulesList(`#${prefix}_rules_list`);
    }

    function showExportDialog() {
        const html = `
        <div style="text-align:left;padding:6px;">
            <h3 style="margin-top:0;">导出美化存档</h3>
            ${buildFilterControlsHtml('pce_popup')}
            <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:14px;">
                <button id="pce_popup_md" class="menu_button">导出 Markdown</button>
                <button id="pce_popup_html" class="menu_button">导出 HTML</button>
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
                        <button id="pce_panel_html" class="menu_button" style="flex:1;">导出 HTML</button>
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
