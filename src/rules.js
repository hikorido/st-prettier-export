import { settings, getActivePresetInfo, syncPresetConfigs } from './settings.js';
import { escapeHtml, escapeAttr, escapeRegExp } from './utils.js';

export function getPresetRegexScripts(ctx) {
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

export function getActiveRegexScripts() {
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

export function getRuleKey(s) {
    return String(s.id || `${s.scriptName}_${s.findRegex}`);
}

export function isPromptOnlyOrDepthLimited(s) {
    const isBeautify = /```html/i.test(s.replaceString || '');
    if (isBeautify || s.markdownOnly === true) {
        return false;
    }
    return s.promptOnly === true;
}

export function countRegexHits(regexStr, messages) {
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

export function hasEffectiveDepthLimit(s) {
    const hasMin = s.minDepth !== null && s.minDepth !== undefined && s.minDepth !== '' && Number(s.minDepth) > 0;
    const hasMax = s.maxDepth !== null && s.maxDepth !== undefined && s.maxDepth !== '' && Number.isFinite(Number(s.maxDepth));
    return hasMin || hasMax;
}

export function getCategorizedRegexScripts(messages = null) {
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

export function getRuleAction(script, presetCfg) {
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

export function setRuleAction(script, action, presetCfg) {
    const key = script.ruleKey || getRuleKey(script);
    if (script.scope === '预设' && presetCfg) {
        if (presetCfg.ruleActions[key] === action) return false;
        presetCfg.ruleActions[key] = action;
        presetCfg.updatedAt = Date.now();
        return true;
    } else {
        if (settings.ruleActions[key] === action) return false;
        settings.ruleActions[key] = action;
        return true;
    }
}

export function getTagAction(tagItem, presetCfg) {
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

export function setTagAction(key, isUserOnly, action, presetCfg) {
    if (!isUserOnly && presetCfg) {
        if (presetCfg.tagActions[key] === action) return false;
        presetCfg.tagActions[key] = action;
        presetCfg.updatedAt = Date.now();
        return true;
    } else {
        if (settings.tagActions[key] === action) return false;
        settings.tagActions[key] = action;
        return true;
    }
}

export const IGNORED_HTML_TAGS = new Set([
    'br', 'hr', 'p', 'span', 'div', 'em', 'i', 'b', 'strong', 'u', 's',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'a', 'img',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre', 'code', 'blockquote',
    'style', 'script', 'html', 'head', 'body', 'meta', 'link', 'title',
    'summary', 'svg', 'path', 'button', 'input', 'textarea', 'select', 'option', 'label',
    'statusplaceholderimpl'
]);

export function buildChatLayers(messages) {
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

export function scanChatState() {
    const { chat } = SillyTavern.getContext();
    const messages = Array.isArray(chat) ? chat.filter(m => !m.is_system) : [];
    const layerInfo = buildChatLayers(messages);
    const presetCfg = syncPresetConfigs({ save: false });
    const { displayScripts, ignoredScripts } = getCategorizedRegexScripts(messages);
    const tagMap = new Map();
    const topLevelKeys = new Set();
    const childKeyMap = new Map();
    let mutated = false;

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
            if (setTagAction(item.key, item.isUserOnly, action, presetCfg)) {
                mutated = true;
            }
        }
    });

    displayScripts.forEach(s => {
        const action = getRuleAction(s, presetCfg);
        if (setRuleAction(s, action, presetCfg)) {
            mutated = true;
        }
    });

    return {
        tags: Array.from(tagMap.values()).sort((a, b) => b.count - a.count),
        displayScripts,
        ignoredScripts,
        presetCfg,
        layerInfo,
        mutated
    };
}

export function parseRegexString(regexStr) {
    const match = regexStr.match(/^\/([\s\S]+)\/([gimsuy]*)$/);
    if (match) {
        return new RegExp(match[1], match[2].includes('g') ? match[2] : match[2] + 'g');
    }
    return new RegExp(regexStr, 'g');
}

export function extractHtmlWidgets(text, widgetsOut, mode = 'apply', collapsedBlocks = null, isMarkdownExport = false) {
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

export function applySingleTagRule(text, item, action, collapsedBlocks, isMarkdownExport) {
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

export function expandRegexReplacement(replaceStr, args) {
    const rawReplace = String(replaceStr ?? '');
    if (!rawReplace) return '';
    const matched = String(args[0] ?? '');
    const lastArg = args[args.length - 1];
    const hasNamedGroups = typeof lastArg === 'object' && lastArg !== null;
    const namedGroups = hasNamedGroups ? lastArg : null;
    const offsetIdx = hasNamedGroups ? args.length - 3 : args.length - 2;
    const captures = offsetIdx > 1 ? args.slice(1, offsetIdx) : [];

    let rendered = rawReplace.replace(/\{\{match\}\}/gi, matched);
    rendered = rendered.replace(/\$(?:\$|&|<([^>]+)>|(\d+))/g, (full, groupName, groupNum) => {
        if (full === '$$') return '$';
        if (full === '$&') return matched;
        if (groupName !== undefined) {
            return (namedGroups && namedGroups[groupName] !== undefined) ? String(namedGroups[groupName]) : '';
        }
        if (groupNum !== undefined) {
            const idx = Number(groupNum);
            if (idx === 0) return matched;
            return (idx >= 1 && idx <= captures.length && captures[idx - 1] !== undefined)
                ? String(captures[idx - 1])
                : '';
        }
        return full;
    });
    return rendered;
}

export function parseMessage(rawText, isMarkdownExport = false, scanState = null) {
    let text = rawText || '';
    const collapsedBlocks = [];
    const widgets = [];
    const { tags = [], displayScripts = [], presetCfg = null } = scanState || {};

    text = text.replace(/<StatusPlaceHolderImpl\s*\/?>/gi, '');
    const rawHtmlItem = tags.find(item => item.type === 'raw_html');
    const rawHtmlAction = rawHtmlItem ? getTagAction(rawHtmlItem, presetCfg) : 'apply';
    text = extractHtmlWidgets(text, widgets, rawHtmlAction, collapsedBlocks, isMarkdownExport);

    const standaloneTags = tags.filter(item => {
        if (item.type === 'raw_html') return false;
        if (!item.matchedRegex) return true;
        return getRuleAction(item.matchedRegex, presetCfg) === 'keep';
    });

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
                const expanded = expandRegexReplacement(replaceStr, args);
                if (script.isBeautify) {
                    return expanded;
                } else {
                    if (!isMarkdownExport && matched.trim()) {
                        collapsedBlocks.push({
                            title: `正则剥离：${escapeHtml(script.scriptName || '未命名规则')}`,
                            content: escapeHtml(matched.trim())
                        });
                    }
                    return expanded;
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

export function formatContentWithWidgets(text, widgets) {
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
        html = html.replace(/“([^“”\n]+)”/g, '<span class="quote">“$1”</span>');
        return `<p>${html.replace(/\n/g, '<br>')}</p>`;
    }).join('');
}

