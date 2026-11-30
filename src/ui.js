import {
    DEFAULT_FALLBACK_FONT,
    PDF_FONT_MODES,
    settings,
    saveSettings,
    getActivePresetInfo,
    syncPresetConfigs,
} from './settings.js';
import { escapeHtml, escapeAttr } from './utils.js';
import {
    PDF_FONT_PRESETS,
    normalizeCustomFontImport,
    detectTavernFontInfo,
    resolveHmThemeFonts,
    saveCustomPdfFontFile,
    clearCustomPdfFontFile,
} from './fonts.js';
import {
    HTML_THEME_PRESETS,
    normalizeHtmlThemeId,
    normalizeDotRailMinWidth,
    detectTavernThemeColors,
} from './themes.js';
import {
    getCategorizedRegexScripts,
    getRuleAction,
    setRuleAction,
    getTagAction,
    setTagAction,
    scanChatState,
} from './rules.js';
import {
    exportRangeState,
    getChatKey,
    fillContiguousRangeSet,
    setContiguousLayerRange,
    updateRangeBoundsFromSelection,
    syncExportRangeWithChat,
    getLayerPreviewText,
    getLayerSearchText,
    buildRangeLabel,
} from './range.js';
import { exportAsHtml } from './export-html.js';
import { exportAsMarkdown } from './export-md.js';
import { exportAsPdf } from './export-pdf.js';
import { checkRemoteVersion, triggerExtensionUpdate } from './updater.js';

function renderLayerPickerList(prefix, scanState, selectedSet) {
    const $picker = $(`#${prefix}_layer_picker`);
    if ($picker.length && !$picker.prop('open')) return;
    const $list = $(`#${prefix}_layer_list`);
    if (!$list.length) return;
    const layers = scanState?.layerInfo?.layers || [];
    if (!layers.length) {
        $list.html('<div style="padding:8px;opacity:0.65;font-size:14px;text-align:center;">暂无可选楼层</div>');
        return;
    }

    const keyword = String($(`#${prefix}_layer_search`).val() || '').trim().toLowerCase();
    const rowsHtml = layers.map(layer => {
        if (keyword) {
            const searchText = getLayerSearchText(layer, scanState);
            if (!searchText.includes(keyword)) return '';
        }
        const checked = selectedSet.has(layer.layerNum);
        const badgeText = layer.isOpening ? '开场白' : `#${layer.layerNum}`;
        const preview = getLayerPreviewText(layer, scanState, 44);
        return `
        <label class="pce-layer-row${checked ? ' is-selected' : ''}" data-layer-num="${layer.layerNum}">
            <input type="checkbox" class="pce-layer-cb" data-layer-num="${layer.layerNum}" ${checked ? 'checked' : ''}>
            <span class="pce-layer-badge${layer.isOpening ? ' is-opening' : ''}">${escapeHtml(badgeText)}</span>
            <span class="pce-layer-preview" title="${escapeAttr(preview)}">${escapeHtml(preview)}</span>
        </label>`;
    }).filter(Boolean).join('');

    $list.html(rowsHtml || '<div style="padding:8px;opacity:0.65;font-size:14px;text-align:center;">没有匹配的楼层</div>');
}

function syncLayerInputsUI(layerInfo, scanState = null) {
    const resolvedScanState = scanState || scanChatState();
    const range = syncExportRangeWithChat(layerInfo);
    const { hasOpening, minLayer, maxLayer, layers } = layerInfo;
    const totalLayers = layers.length;
    const selectedLayers = layers.filter(l => range.selectedLayerNums.has(l.layerNum));
    const selectedCount = selectedLayers.length;

    const summaryText = maxLayer > 0
        ? `共 ${maxLayer} 层${hasOpening ? '（0 = 开场白）' : ''}`
        : (hasOpening ? '仅含开场白 (0)' : '暂无记录');
    const rangeLabel = selectedCount === 0
        ? '未选择任何楼层'
        : (selectedCount === totalLayers ? `全部 (${totalLayers} 层)` : buildRangeLabel(selectedLayers));

    ['pce_panel', 'pce_popup'].forEach(prefix => {
        const $from = $(`#${prefix}_from_layer`);
        const $to = $(`#${prefix}_to_layer`);
        const $sum = $(`#${prefix}_layer_summary`);
        const $pickerCount = $(`#${prefix}_picker_count`);
        const $footerInfo = $(`#${prefix}_footer_range_info`);
        const $noOpenBtn = $(`#${prefix}_range_no_opening`);

        if ($from.length) {
            $from.attr('min', minLayer).attr('max', maxLayer).val(range.fromLayer);
        }
        if ($to.length) {
            $to.attr('min', minLayer).attr('max', maxLayer).val(range.toLayer);
        }
        if ($sum.length) {
            $sum.text(summaryText);
        }
        if ($pickerCount.length) {
            $pickerCount.text(`已选 ${selectedCount}/${totalLayers} 层`);
        }
        if ($footerInfo.length) {
            $footerInfo.text(rangeLabel);
        }
        if ($noOpenBtn.length) {
            $noOpenBtn.prop('disabled', !hasOpening || maxLayer <= 0);
        }
        renderLayerPickerList(prefix, resolvedScanState, range.selectedLayerNums);
    });
}

function renderUnifiedRulesList(containerSelector) {
    const container = $(containerSelector);
    if (!container.length) return;
    const scanState = scanChatState();
    const { tags, displayScripts, ignoredScripts, presetCfg, layerInfo, mutated } = scanState;
    const { name: activePresetName } = getActivePresetInfo();
    if (mutated) {
        saveSettings();
    }
    syncLayerInputsUI(layerInfo, scanState);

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
            childHint = `<span style="opacity:0.55;font-size:13px;margin-left:6px;" title="内部包含: ${escapeHtml(childDisplays.join(', '))}">含 ${escapeHtml(preview)}</span>`;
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
            <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px;" title="${escapeHtml(t.display)}">
                ${prefixMark}<code>${escapeHtml(t.display)}</code> <span style="opacity:0.65;font-size:14px;">(${t.count}次)</span>${childHint}
            </div>
            <select class="text_pole pce-tag-action-sel" data-key="${escapeHtml(t.key)}" data-user-only="${t.isUserOnly ? '1' : '0'}" style="width:auto;min-width:142px;padding:3px 6px;font-size:15px;margin:0;flex-shrink:0;">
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
        const scopeTag = showScope ? `<span style="opacity:0.75;font-size:13px;">[${s.scope}]</span>` : '';
        const typeBadge = s.isBeautify
            ? '<span style="color:#409eff;font-size:13px;">[美化]</span>'
            : '<span style="color:#e6a23c;font-size:13px;">[清洗]</span>';
        const depthBadge = s.hasDepthLimit
            ? '<span style="opacity:0.65;font-size:13px;margin-left:3px;" title="该规则设置了楼层深度限制，默认跳过">[限楼层]</span>'
            : '';
        const tagBadge = s.matchedTags && s.matchedTags.length > 0
            ? `<span style="opacity:0.75;font-size:13px;margin-left:4px;">(${escapeHtml(s.matchedTags.map(t => t.display).join(', '))})</span>`
            : '';
        const hitHint = s.hitCount > 0
            ? `<span style="color:#67c23a;font-size:13px;margin-left:4px;">命中 ${s.hitCount} 次</span>`
            : '<span style="opacity:0.45;font-size:13px;margin-left:4px;">当前会话未扫描到</span>';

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
            <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px;" title="${escapeHtml(s.findRegex)}">
                ${scopeTag}${typeBadge}${depthBadge} <span>${escapeHtml(s.scriptName || '未命名')}</span>${tagBadge}${hitHint}
            </div>
            <select class="text_pole pce-rule-action-sel" data-key="${escapeHtml(s.ruleKey)}" data-scope="${escapeHtml(s.scope)}" style="width:auto;min-width:142px;padding:3px 6px;font-size:15px;margin:0;flex-shrink:0;">
                ${optionsHtml}
            </select>
        </div>`;
    };

    const sortScriptsByHit = (arr) => [...arr].sort((a, b) => (b.hitCount > 0 ? 1 : 0) - (a.hitCount > 0 ? 1 : 0) || b.hitCount - a.hitCount);

    const buildGroupHtml = (title, count, bodyHtml, openByDefault = true, badge = '') => {
        if (!bodyHtml) return '';
        return `
        <details ${openByDefault ? 'open' : ''} style="border:1px solid var(--SmartThemeBorderColor);border-radius:6px;padding:6px 10px;">
            <summary style="cursor:pointer;font-size:15px;font-weight:bold;user-select:none;padding:2px 0;">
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
        const presetBadge = activePresetName ? '<span style="font-size:13px;font-weight:normal;color:#67c23a;margin-left:6px;">独立配置</span>' : '';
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
        <details style="margin-top:4px;opacity:0.7;font-size:13px;">
            <summary style="cursor:pointer;user-select:none;">已自动忽略 ${ignoredScripts.length} 条仅提示词/楼层深度限制正则（如不发送远端楼层）</summary>
            <div style="padding:4px 8px;line-height:1.5;">${escapeHtml(ignoredNames)}</div>
        </details>`);
    }

    if (sections.length === 0) {
        container.html('<div style="opacity:0.6;font-size:14px;">当前会话未检测到特殊标签，也没有已启用的导出相关正则</div>');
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


export function updateWandVisibility() {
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


function refreshTavernFontUI(prefix) {
    const infoIds = [`#${prefix}_tavern_font_info`, `#${prefix}_pdf_tavern_font_info`];
    const render = () => {
        const info = detectTavernFontInfo();
        const html =
            `<div>检测到当前酒馆字体：<b>${escapeHtml(info.primaryFont)}</b></div>` +
            `<div style="opacity:0.78;">来源：${escapeHtml(info.sourceLabel)}</div>`;
        infoIds.forEach(sel => {
            const $el = $(sel);
            if ($el.length) $el.html(html);
        });
    };
    render();
    resolveHmThemeFonts().then(overlay => {
        if (overlay) {
            render();
        }
    }).catch(() => {});
}

function renderSingleThemePreviewBox($box, themeId, redetectBtnId, onRedetect) {
    if (!$box.length) return;
    const preset = HTML_THEME_PRESETS.find(t => t.id === themeId);
    let vars;
    let headerHtml = '';

    if (themeId === 'tavern') {
        const detected = detectTavernThemeColors();
        vars = detected.vars;
        headerHtml = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <span>已读取当前酒馆配色（<b>${detected.isDark ? '深色系' : '浅色系'}</b>）</span>
                <button type="button" id="${redetectBtnId}" class="menu_button" style="padding:2px 6px;font-size:13px;white-space:nowrap;">重新检测</button>
            </div>`;
    } else {
        vars = (preset && preset.vars) || HTML_THEME_PRESETS.find(t => t.id === 'light').vars;
        headerHtml = `<div style="opacity:0.85;">配色预览：<b>${escapeHtml(preset ? preset.label : '')}</b></div>`;
    }

    const chips = [
        { label: '背景', color: vars.bg },
        { label: '正文', color: vars.text },
        { label: '强调', color: vars.accent },
        { label: '用户块', color: vars.userBg }
    ].map(c =>
        `<span class="pce-swatch-chip"><span class="pce-swatch-dot" style="background:${escapeAttr(c.color)};"></span>${escapeHtml(c.label)}</span>`
    ).join('');

    $box.html(`${headerHtml}<div class="pce-swatch-row">${chips}</div>`);
    if (themeId === 'tavern') {
        $(`#${redetectBtnId}`).on('click', onRedetect);
    }
}

function refreshThemePreviewUI(prefix) {
    const other = prefix === 'pce_panel' ? 'pce_popup' : 'pce_panel';
    const onRedetect = () => {
        refreshThemePreviewUI(prefix);
        refreshThemePreviewUI(other);
    };
    renderSingleThemePreviewBox(
        $(`#${prefix}_theme_preview_box`),
        normalizeHtmlThemeId(settings.htmlDefaultTheme),
        `${prefix}_redetect_theme`,
        onRedetect
    );
    renderSingleThemePreviewBox(
        $(`#${prefix}_pdf_theme_preview_box`),
        normalizeHtmlThemeId(settings.pdfDefaultTheme || 'sepia'),
        `${prefix}_pdf_redetect_theme`,
        onRedetect
    );
}

function buildFilterControlsHtml(prefix, options = {}) {
    const isPanel = Boolean(options.isPanel);
    const includeUser = settings.exportIncludeUser !== false;
    const showToc = settings.htmlShowToc !== false;
    const enableDotRail = settings.htmlEnableDotRail !== false;
    const dotRailMinWidth = normalizeDotRailMinWidth(settings.htmlDotRailMinWidth);
    const dividerMode = ['layer', 'number', 'line', 'none'].includes(settings.htmlLayerDividerMode)
        ? settings.htmlLayerDividerMode
        : (settings.htmlShowLayerDivider === false ? 'none' : 'layer');
    const showAvatar = settings.htmlShowAvatar === true;
    const defaultTheme = normalizeHtmlThemeId(settings.htmlDefaultTheme);
    const themeOptionsHtml = HTML_THEME_PRESETS.map(t =>
        `<option value="${escapeAttr(t.id)}" ${defaultTheme === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`
    ).join('');
    const fontMode = settings.htmlFontMode === 'custom' ? 'custom' : 'tavern';
    const fallbackFont = settings.htmlFallbackFont ?? DEFAULT_FALLBACK_FONT;
    const customImport = settings.htmlCustomFontImport || '';
    const customFamily = settings.htmlCustomFontFamily || '';

    const pdfShowToc = settings.pdfShowToc !== false;
    const pdfShowAvatar = settings.pdfShowAvatar === true;
    const pdfDividerMode = ['layer', 'number', 'line', 'none'].includes(settings.pdfLayerDividerMode)
        ? settings.pdfLayerDividerMode
        : 'layer';
    const pdfPageStructure = settings.pdfPageStructure === 'continuous' ? 'continuous' : 'paged';
    const pdfCollapseMode = ['hide', 'inline', 'appendix'].includes(settings.pdfCollapseMode)
        ? settings.pdfCollapseMode
        : 'inline';
    const pdfDefaultTheme = normalizeHtmlThemeId(settings.pdfDefaultTheme || 'sepia');
    const pdfThemeOptionsHtml = HTML_THEME_PRESETS.map(t =>
        `<option value="${escapeAttr(t.id)}" ${pdfDefaultTheme === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`
    ).join('');
    const pdfFontMode = PDF_FONT_MODES.includes(settings.pdfFontMode) ? settings.pdfFontMode : 'tavern';
    const pdfFontOptionsHtml = PDF_FONT_PRESETS.map(p =>
        `<option value="${escapeAttr(p.id)}" ${pdfFontMode === p.id ? 'selected' : ''}>${escapeHtml(p.label)}</option>`
    ).join('');
    const pdfFallbackFont = settings.pdfFallbackFont ?? DEFAULT_FALLBACK_FONT;
    const pdfCustomImport = settings.pdfCustomFontImport || '';
    const pdfCustomFamily = settings.pdfCustomFontFamily || '';
    const pdfCustomFontName = settings.pdfCustomFontName || '';

    const panelOnlySettingsHtml = isPanel ? `
        <div class="pce-setting-card" style="padding:6px 8px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                <span id="pce_version_status" style="font-size:14px;">版本状态未检测</span>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                    <button id="pce_check_ver_btn" class="menu_button" style="padding:2px 8px;font-size:14px;white-space:nowrap;">检查更新</button>
                    <button id="pce_update_now_btn" class="menu_button" style="padding:2px 8px;font-size:14px;white-space:nowrap;display:none;">立即更新</button>
                </div>
            </div>
            <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:15px;">
                <input type="checkbox" id="pce_show_in_wand" ${settings.showInWand ? 'checked' : ''}>
                <span>在输入框左侧魔棒菜单中显示快捷导出按钮</span>
            </label>
        </div>` : '';

    return `
    <div id="${prefix}_tabs" class="pce-tabs">
        <button type="button" class="pce-tab-btn active" data-tab="main">规则与过滤</button>
        <button type="button" class="pce-tab-btn" data-tab="settings">导出设置</button>
    </div>

    <div id="${prefix}_tab_main" class="pce-tab-panel active">
        <div style="margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">
                <span style="font-weight:bold;font-size:15px;">会话内容过滤与美化规则</span>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                    <button id="${prefix}_toggle_novel" class="menu_button" style="padding:2px 8px;font-size:14px;white-space:nowrap;" title="一键将所有美化组件设为彻底删除或恢复渲染">纯享文字</button>
                    <button id="${prefix}_scan_rules" class="menu_button" style="padding:2px 8px;font-size:14px;white-space:nowrap;">扫描 / 刷新</button>
                </div>
            </div>
            <div id="${prefix}_rules_list" style="display:flex;flex-direction:column;gap:8px;"></div>
        </div>
    </div>

    <div id="${prefix}_tab_settings" class="pce-tab-panel">
        ${panelOnlySettingsHtml}
        <div class="pce-setting-card" id="${prefix}_range_card">
            <div class="pce-setting-title">
                <span>导出范围与内容</span>
                <span id="${prefix}_layer_summary" style="font-size:14px;font-weight:normal;opacity:0.7;"></span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;font-size:15px;">
                <span>第</span>
                <input type="number" id="${prefix}_from_layer" class="text_pole" style="width:64px;padding:3px 6px;margin:0;text-align:center;" min="0" value="0">
                <span>层 至 第</span>
                <input type="number" id="${prefix}_to_layer" class="text_pole" style="width:64px;padding:3px 6px;margin:0;text-align:center;" min="0" value="0">
                <span>层</span>
            </div>
            <div class="pce-quick-btns">
                <button type="button" id="${prefix}_reset_range" class="menu_button">全部</button>
                <button type="button" id="${prefix}_range_no_opening" class="menu_button">不含开场白</button>
                <button type="button" id="${prefix}_range_recent_10" class="menu_button">最近 10 层</button>
                <button type="button" id="${prefix}_range_recent_20" class="menu_button">最近 20 层</button>
            </div>
            <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:15px;">
                <input type="checkbox" id="${prefix}_include_user" ${includeUser ? 'checked' : ''}>
                <span>导出用户消息（User）</span>
            </label>
            <details class="pce-layer-picker" id="${prefix}_layer_picker">
                <summary>
                    <span>可视化点选楼层（支持搜索 / Shift 连选）</span>
                    <span id="${prefix}_picker_count" style="opacity:0.75;">已选 0/0 层</span>
                </summary>
                <div class="pce-layer-picker-body">
                    <div class="pce-layer-toolbar">
                        <input type="text" id="${prefix}_layer_search" class="text_pole" style="flex:1;min-width:120px;padding:3px 7px;margin:0;font-size:14px;" placeholder="搜剧情关键词或 #层号...">
                        <button type="button" id="${prefix}_layer_sel_all" class="menu_button">全选</button>
                        <button type="button" id="${prefix}_layer_sel_invert" class="menu_button">反选</button>
                        <button type="button" id="${prefix}_layer_sel_none" class="menu_button">清空</button>
                    </div>
                    <div class="pce-layer-list" id="${prefix}_layer_list"></div>
                </div>
            </details>
        </div>

        <div class="pce-setting-card">
            <div class="pce-setting-title" style="margin-bottom:10px;">
                <span>排版与外观（独立配置）</span>
                <div class="pce-fmt-switch" id="${prefix}_fmt_switch">
                    <button type="button" class="pce-fmt-btn active" data-fmt="html">HTML 排版</button>
                    <button type="button" class="pce-fmt-btn" data-fmt="pdf">PDF 排版</button>
                </div>
            </div>

            <div id="${prefix}_fmt_pane_html" class="pce-fmt-pane active">
                <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;">
                    <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:15px;">
                        <input type="checkbox" id="${prefix}_html_show_toc" ${showToc ? 'checked' : ''}>
                        <span>生成层数跳转目录</span>
                    </label>
                    <div id="${prefix}_dot_rail_opt" style="display:${showToc ? 'flex' : 'none'};align-items:center;gap:6px;flex-wrap:wrap;padding-left:20px;font-size:14px;">
                        <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                            <input type="checkbox" id="${prefix}_html_enable_dot_rail" ${enableDotRail ? 'checked' : ''}>
                            <span>当视口宽度 ≥</span>
                        </label>
                        <input type="number" id="${prefix}_html_dot_rail_width" class="text_pole" style="width:66px;padding:2px 6px;margin:0;text-align:center;font-size:13px;" min="480" max="3840" step="20" value="${dotRailMinWidth}">
                        <span>px 时启用左侧逐层圆点目录</span>
                    </div>
                    <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:15px;">
                        <input type="checkbox" id="${prefix}_html_show_avatar" ${showAvatar ? 'checked' : ''}>
                        <span>包含角色头像（内嵌离线）</span>
                    </label>
                </div>
                <div class="pce-setting-row">
                    <span>层数分隔线</span>
                    <select id="${prefix}_html_divider_mode" class="text_pole" style="width:auto;min-width:140px;padding:3px 8px;margin:0;font-size:14px;">
                        <option value="layer" ${dividerMode === 'layer' ? 'selected' : ''}>第 X 层</option>
                        <option value="number" ${dividerMode === 'number' ? 'selected' : ''}>01（数字）</option>
                        <option value="line" ${dividerMode === 'line' ? 'selected' : ''}>仅分隔线（无文字）</option>
                        <option value="none" ${dividerMode === 'none' ? 'selected' : ''}>不显示</option>
                    </select>
                </div>
                <div class="pce-setting-row">
                    <span>默认配色方案</span>
                    <select id="${prefix}_html_default_theme" class="text_pole" style="width:auto;min-width:160px;padding:3px 8px;margin:0;font-size:14px;">
                        ${themeOptionsHtml}
                    </select>
                </div>
                <div id="${prefix}_theme_preview_box" class="pce-font-detect-box" style="margin-top:4px;"></div>
                <div class="pce-setting-row">
                    <span>正文字体模式</span>
                    <select id="${prefix}_html_font_mode" class="text_pole" style="width:auto;min-width:160px;padding:3px 8px;margin:0;font-size:14px;">
                        <option value="tavern" ${fontMode === 'tavern' ? 'selected' : ''}>匹配当前酒馆字体</option>
                        <option value="custom" ${fontMode === 'custom' ? 'selected' : ''}>自定义字体</option>
                    </select>
                </div>

                <div id="${prefix}_tavern_font_box" style="display:${fontMode === 'tavern' ? 'block' : 'none'};">
                    <div class="pce-font-detect-box">
                        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                            <div id="${prefix}_tavern_font_info" style="flex:1;"></div>
                            <button type="button" id="${prefix}_redetect_font" class="menu_button" style="padding:2px 6px;font-size:13px;white-space:nowrap;">重新检测</button>
                        </div>
                    </div>
                </div>

                <div id="${prefix}_custom_font_box" style="display:${fontMode === 'custom' ? 'block' : 'none'};margin-top:6px;">
                    <div style="margin-bottom:8px;">
                        <label class="pce-field-label" for="${prefix}_custom_font_import">自定义字体导入代码（支持 @import / @font-face / 字体 CSS 链接）</label>
                        <textarea id="${prefix}_custom_font_import" class="text_pole" rows="3" style="width:100%;font-size:14px;padding:5px 7px;margin:0;resize:vertical;" placeholder="例如：@import url('https://fonts.googleapis.com/css2?family=Noto+Serif+SC&display=swap');">${escapeHtml(customImport)}</textarea>
                    </div>
                    <div style="margin-bottom:8px;">
                        <label class="pce-field-label" for="${prefix}_custom_font_family">自定义字体名称（font-family，留空则尝试自动提取）</label>
                        <input type="text" id="${prefix}_custom_font_family" class="text_pole" style="width:100%;font-size:14px;padding:4px 7px;margin:0;" placeholder="例如：&quot;Noto Serif SC&quot;, serif" value="${escapeAttr(customFamily)}">
                    </div>
                </div>

                <div style="margin-top:6px;">
                    <label class="pce-field-label" for="${prefix}_fallback_font">Fallback 备用字体（兜底字体链，默认附带在线京华老宋 KingHwaOldSong）</label>
                    <input type="text" id="${prefix}_fallback_font" class="text_pole" style="width:100%;font-size:14px;padding:4px 7px;margin:0;" value="${escapeAttr(fallbackFont)}">
                </div>
            </div>

            <div id="${prefix}_fmt_pane_pdf" class="pce-fmt-pane">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                    <span style="font-size:13px;opacity:0.75;">专为手机屏幕宽度 (375pt) 优化的原生 PDF 读本</span>
                    <button type="button" id="${prefix}_pdf_sync_from_html" class="pce-link-btn" style="font-size:13px;white-space:nowrap;">从 HTML 排版同步</button>
                </div>
                <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;">
                    <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:15px;">
                        <input type="checkbox" id="${prefix}_pdf_show_toc" ${pdfShowToc ? 'checked' : ''}>
                        <span>生成扉页跳转目录（含页脚「↑ 目录」返回链接）</span>
                    </label>
                    <label class="checkbox_label" style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:15px;">
                        <input type="checkbox" id="${prefix}_pdf_show_avatar" ${pdfShowAvatar ? 'checked' : ''}>
                        <span>包含角色头像</span>
                    </label>
                </div>
                <div class="pce-setting-row">
                    <span>PDF 页面结构</span>
                    <select id="${prefix}_pdf_page_structure" class="text_pole" style="width:auto;min-width:160px;padding:3px 8px;margin:0;font-size:14px;">
                        <option value="paged" ${pdfPageStructure === 'paged' ? 'selected' : ''}>手机竖屏分页 (9:16)</option>
                        <option value="continuous" ${pdfPageStructure === 'continuous' ? 'selected' : ''}>按层自适应长页（无截断）</option>
                    </select>
                </div>
                <div class="pce-setting-row">
                    <span>折叠内容展示</span>
                    <select id="${prefix}_pdf_collapse_mode" class="text_pole" style="width:auto;min-width:160px;padding:3px 8px;margin:0;font-size:14px;">
                        <option value="hide" ${pdfCollapseMode === 'hide' ? 'selected' : ''}>A. 隐藏折叠（纯享正文）</option>
                        <option value="inline" ${pdfCollapseMode === 'inline' ? 'selected' : ''}>B. 左细线轻批注</option>
                        <option value="appendix" ${pdfCollapseMode === 'appendix' ? 'selected' : ''}>C. 文末尾注（双向跳转）</option>
                    </select>
                </div>
                <div class="pce-setting-row">
                    <span>层数分隔线</span>
                    <select id="${prefix}_pdf_divider_mode" class="text_pole" style="width:auto;min-width:140px;padding:3px 8px;margin:0;font-size:14px;">
                        <option value="layer" ${pdfDividerMode === 'layer' ? 'selected' : ''}>第 X 层</option>
                        <option value="number" ${pdfDividerMode === 'number' ? 'selected' : ''}>01（数字）</option>
                        <option value="line" ${pdfDividerMode === 'line' ? 'selected' : ''}>仅分隔线（无文字）</option>
                        <option value="none" ${pdfDividerMode === 'none' ? 'selected' : ''}>不显示</option>
                    </select>
                </div>
                <div class="pce-setting-row">
                    <span>PDF 配色方案</span>
                    <select id="${prefix}_pdf_default_theme" class="text_pole" style="width:auto;min-width:160px;padding:3px 8px;margin:0;font-size:14px;">
                        ${pdfThemeOptionsHtml}
                    </select>
                </div>
                <div id="${prefix}_pdf_theme_preview_box" class="pce-font-detect-box" style="margin-top:4px;"></div>
                <div class="pce-setting-row">
                    <span>正文字体选择</span>
                    <select id="${prefix}_pdf_font_mode" class="text_pole" style="width:auto;min-width:160px;padding:3px 8px;margin:0;font-size:14px;">
                        ${pdfFontOptionsHtml}
                    </select>
                </div>

                <div id="${prefix}_pdf_tavern_font_box" style="display:${pdfFontMode === 'tavern' ? 'block' : 'none'};">
                    <div class="pce-font-detect-box">
                        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                            <div id="${prefix}_pdf_tavern_font_info" style="flex:1;"></div>
                            <button type="button" id="${prefix}_pdf_redetect_font" class="menu_button" style="padding:2px 6px;font-size:13px;white-space:nowrap;">重新检测</button>
                        </div>
                    </div>
                </div>

                <div id="${prefix}_pdf_custom_font_box" style="display:${pdfFontMode === 'custom' ? 'block' : 'none'};margin-top:6px;">
                    <div style="margin-bottom:8px;">
                        <label class="pce-field-label">上传本地字体文件（推荐，支持 .ttf / .otf / .ttc，直接内嵌进 PDF）</label>
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            <input type="file" id="${prefix}_pdf_custom_font_file" accept=".ttf,.otf,.ttc,.woff" style="display:none;">
                            <button type="button" id="${prefix}_pdf_custom_font_upload_btn" class="menu_button" style="padding:3px 10px;font-size:13px;">选择字体文件</button>
                            <button type="button" id="${prefix}_pdf_custom_font_clear_btn" class="menu_button" style="padding:3px 8px;font-size:13px;display:${pdfCustomFontName ? 'inline-block' : 'none'};">清除</button>
                            <span id="${prefix}_pdf_custom_font_file_status" style="font-size:13px;opacity:0.8;">${pdfCustomFontName ? `已选择：${escapeHtml(pdfCustomFontName)}` : '未上传本地字体文件'}</span>
                        </div>
                    </div>
                    <div style="margin-bottom:8px;">
                        <label class="pce-field-label" for="${prefix}_pdf_custom_font_import">或填入自定义字体导入代码（支持 @import / @font-face / 字体直链）</label>
                        <textarea id="${prefix}_pdf_custom_font_import" class="text_pole" rows="3" style="width:100%;font-size:14px;padding:5px 7px;margin:0;resize:vertical;" placeholder="例如：@import url('https://fonts.googleapis.com/css2?family=Noto+Serif+SC&display=swap');">${escapeHtml(pdfCustomImport)}</textarea>
                    </div>
                    <div style="margin-bottom:8px;">
                        <label class="pce-field-label" for="${prefix}_pdf_custom_font_family">自定义字体名称（font-family，留空则尝试自动提取）</label>
                        <input type="text" id="${prefix}_pdf_custom_font_family" class="text_pole" style="width:100%;font-size:14px;padding:4px 7px;margin:0;" placeholder="例如：&quot;Noto Serif SC&quot;, serif" value="${escapeAttr(pdfCustomFamily)}">
                    </div>
                </div>

                <div style="margin-top:6px;">
                    <label class="pce-field-label" for="${prefix}_pdf_fallback_font">Fallback 备用字体（兜底字体链，默认附带在线京华老宋 KingHwaOldSong）</label>
                    <input type="text" id="${prefix}_pdf_fallback_font" class="text_pole" style="width:100%;font-size:14px;padding:4px 7px;margin:0;" value="${escapeAttr(pdfFallbackFont)}">
                </div>
            </div>
        </div>
    </div>`;
}

function bindFilterControlEvents(prefix) {
    const other = prefix === 'pce_panel' ? 'pce_popup' : 'pce_panel';

    $(`#${prefix}_tabs .pce-tab-btn`).on('click', function () {
        const tab = $(this).data('tab');
        $(`#${prefix}_tabs .pce-tab-btn`).removeClass('active');
        $(this).addClass('active');
        $(`#${prefix}_tab_main, #${prefix}_tab_settings`).removeClass('active');
        $(`#${prefix}_tab_${tab}`).addClass('active');
        if (tab === 'settings') {
            refreshTavernFontUI(prefix);
            refreshThemePreviewUI(prefix);
        }
    });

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
        setContiguousLayerRange(layerInfo, fromVal, toVal);
        syncLayerInputsUI(layerInfo);
    };

    $(`#${prefix}_from_layer, #${prefix}_to_layer`).on('change', updateLayerInput);

    $(`#${prefix}_reset_range`).on('click', () => {
        const { layerInfo } = scanChatState();
        setContiguousLayerRange(layerInfo, layerInfo.minLayer, layerInfo.maxLayer);
        syncLayerInputsUI(layerInfo);
    });

    $(`#${prefix}_range_no_opening`).on('click', () => {
        const { layerInfo } = scanChatState();
        if (layerInfo.maxLayer <= 0) return;
        setContiguousLayerRange(layerInfo, Math.max(1, layerInfo.minLayer), layerInfo.maxLayer);
        syncLayerInputsUI(layerInfo);
    });

    const selectRecentLayers = count => {
        const { layerInfo } = scanChatState();
        const nums = layerInfo.layers.map(l => l.layerNum);
        if (!nums.length) return;
        const startIdx = Math.max(0, nums.length - count);
        setContiguousLayerRange(layerInfo, nums[startIdx], nums[nums.length - 1]);
        syncLayerInputsUI(layerInfo);
    };

    $(`#${prefix}_range_recent_10`).on('click', () => selectRecentLayers(10));
    $(`#${prefix}_range_recent_20`).on('click', () => selectRecentLayers(20));

    $(`#${prefix}_layer_search`).on('input', () => {
        const scanState = scanChatState();
        const range = syncExportRangeWithChat(scanState.layerInfo);
        renderLayerPickerList(prefix, scanState, range.selectedLayerNums);
    });

    $(`#${prefix}_layer_picker`).on('toggle', function () {
        if ($(this).prop('open')) {
            const scanState = scanChatState();
            const range = syncExportRangeWithChat(scanState.layerInfo);
            renderLayerPickerList(prefix, scanState, range.selectedLayerNums);
        }
    });

    $(`#${prefix}_layer_sel_all`).on('click', () => {
        const { layerInfo } = scanChatState();
        setContiguousLayerRange(layerInfo, layerInfo.minLayer, layerInfo.maxLayer);
        syncLayerInputsUI(layerInfo);
    });

    $(`#${prefix}_layer_sel_none`).on('click', () => {
        const { layerInfo } = scanChatState();
        exportRangeState.chatKey = getChatKey();
        exportRangeState.selectedLayerNums = new Set();
        exportRangeState.lastClickedLayer = null;
        updateRangeBoundsFromSelection(layerInfo);
        syncLayerInputsUI(layerInfo);
    });

    $(`#${prefix}_layer_sel_invert`).on('click', () => {
        const { layerInfo } = scanChatState();
        const range = syncExportRangeWithChat(layerInfo);
        const next = new Set();
        layerInfo.layers.forEach(l => {
            if (!range.selectedLayerNums.has(l.layerNum)) {
                next.add(l.layerNum);
            }
        });
        exportRangeState.selectedLayerNums = next;
        exportRangeState.lastClickedLayer = null;
        updateRangeBoundsFromSelection(layerInfo);
        syncLayerInputsUI(layerInfo);
    });

    $(`#${prefix}_layer_list`).on('click', '.pce-layer-row', function (e) {
        e.preventDefault();
        const layerNum = parseInt($(this).data('layer-num'), 10);
        if (Number.isNaN(layerNum)) return;

        const { layerInfo } = scanChatState();
        syncExportRangeWithChat(layerInfo);
        const orderedNums = layerInfo.layers.map(l => l.layerNum);
        const targetChecked = !exportRangeState.selectedLayerNums.has(layerNum);

        if (e.shiftKey && exportRangeState.lastClickedLayer !== null) {
            const startIdx = orderedNums.indexOf(exportRangeState.lastClickedLayer);
            const endIdx = orderedNums.indexOf(layerNum);
            if (startIdx !== -1 && endIdx !== -1) {
                const low = Math.min(startIdx, endIdx);
                const high = Math.max(startIdx, endIdx);
                for (let i = low; i <= high; i++) {
                    if (targetChecked) {
                        exportRangeState.selectedLayerNums.add(orderedNums[i]);
                    } else {
                        exportRangeState.selectedLayerNums.delete(orderedNums[i]);
                    }
                }
            } else if (targetChecked) {
                exportRangeState.selectedLayerNums.add(layerNum);
            } else {
                exportRangeState.selectedLayerNums.delete(layerNum);
            }
        } else if (targetChecked) {
            exportRangeState.selectedLayerNums.add(layerNum);
        } else {
            exportRangeState.selectedLayerNums.delete(layerNum);
        }

        exportRangeState.lastClickedLayer = layerNum;
        updateRangeBoundsFromSelection(layerInfo);
        syncLayerInputsUI(layerInfo);
    });

    $(`#${prefix}_jump_range`).on('click', () => {
        $(`#${prefix}_tabs .pce-tab-btn[data-tab="settings"]`).trigger('click');
        const $picker = $(`#${prefix}_layer_picker`);
        if ($picker.length) $picker.prop('open', true);
        const cardEl = document.getElementById(`${prefix}_range_card`);
        if (cardEl && typeof cardEl.scrollIntoView === 'function') {
            cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    });

    $(`#${prefix}_include_user`).on('change', function () {
        settings.exportIncludeUser = $(this).is(':checked');
        saveSettings();
        $(`#${other}_include_user`).prop('checked', settings.exportIncludeUser);
    });

    $(`#${prefix}_html_show_toc`).on('change', function () {
        settings.htmlShowToc = $(this).is(':checked');
        saveSettings();
        $(`#${prefix}_dot_rail_opt`).toggle(settings.htmlShowToc);
        $(`#${other}_html_show_toc`).prop('checked', settings.htmlShowToc);
        $(`#${other}_dot_rail_opt`).toggle(settings.htmlShowToc);
    });

    $(`#${prefix}_html_enable_dot_rail`).on('change', function () {
        settings.htmlEnableDotRail = $(this).is(':checked');
        saveSettings();
        $(`#${other}_html_enable_dot_rail`).prop('checked', settings.htmlEnableDotRail);
    });

    $(`#${prefix}_html_dot_rail_width`).on('change blur', function () {
        const normalized = normalizeDotRailMinWidth($(this).val());
        settings.htmlDotRailMinWidth = normalized;
        $(this).val(normalized);
        saveSettings();
        $(`#${other}_html_dot_rail_width`).val(normalized);
    });

    $(`#${prefix}_html_divider_mode`).on('change', function () {
        const val = $(this).val();
        settings.htmlLayerDividerMode = ['layer', 'number', 'line', 'none'].includes(val) ? val : 'layer';
        settings.htmlShowLayerDivider = settings.htmlLayerDividerMode !== 'none';
        saveSettings();
        $(`#${other}_html_divider_mode`).val(settings.htmlLayerDividerMode);
    });

    $(`#${prefix}_html_show_avatar`).on('change', function () {
        settings.htmlShowAvatar = $(this).is(':checked');
        saveSettings();
        $(`#${other}_html_show_avatar`).prop('checked', settings.htmlShowAvatar);
    });

    $(`#${prefix}_html_default_theme`).on('change', function () {
        settings.htmlDefaultTheme = normalizeHtmlThemeId($(this).val());
        saveSettings();
        $(`#${other}_html_default_theme`).val(settings.htmlDefaultTheme);
        refreshThemePreviewUI(prefix);
        refreshThemePreviewUI(other);
    });

    const applyFontModeUI = (targetPrefix, mode) => {
        $(`#${targetPrefix}_tavern_font_box`).toggle(mode === 'tavern');
        $(`#${targetPrefix}_custom_font_box`).toggle(mode === 'custom');
        if (mode === 'tavern') {
            refreshTavernFontUI(targetPrefix);
        }
    };

    $(`#${prefix}_html_font_mode`).on('change', function () {
        settings.htmlFontMode = $(this).val() === 'custom' ? 'custom' : 'tavern';
        saveSettings();
        applyFontModeUI(prefix, settings.htmlFontMode);
        $(`#${other}_html_font_mode`).val(settings.htmlFontMode);
        applyFontModeUI(other, settings.htmlFontMode);
    });

    $(`#${prefix}_redetect_font`).on('click', () => {
        refreshTavernFontUI(prefix);
        refreshTavernFontUI(other);
    });

    $(`#${prefix}_custom_font_import`).on('input change', function () {
        settings.htmlCustomFontImport = $(this).val();
        saveSettings();
        const $other = $(`#${other}_custom_font_import`);
        if ($other.length && $other.val() !== settings.htmlCustomFontImport) {
            $other.val(settings.htmlCustomFontImport);
        }
    });

    $(`#${prefix}_custom_font_family`).on('input change', function () {
        settings.htmlCustomFontFamily = $(this).val();
        saveSettings();
        const $other = $(`#${other}_custom_font_family`);
        if ($other.length && $other.val() !== settings.htmlCustomFontFamily) {
            $other.val(settings.htmlCustomFontFamily);
        }
    });

    $(`#${prefix}_fallback_font`).on('input change', function () {
        settings.htmlFallbackFont = $(this).val();
        saveSettings();
        const $other = $(`#${other}_fallback_font`);
        if ($other.length && $other.val() !== settings.htmlFallbackFont) {
            $other.val(settings.htmlFallbackFont);
        }
    });

    // HTML / PDF format appearance sub-pane switch
    $(`#${prefix}_fmt_switch .pce-fmt-btn`).on('click', function () {
        const fmt = $(this).data('fmt') === 'pdf' ? 'pdf' : 'html';
        $(`#${prefix}_fmt_switch .pce-fmt-btn`).removeClass('active');
        $(this).addClass('active');
        $(`#${prefix}_fmt_pane_html, #${prefix}_fmt_pane_pdf`).removeClass('active');
        $(`#${prefix}_fmt_pane_${fmt}`).addClass('active');
        refreshTavernFontUI(prefix);
        refreshThemePreviewUI(prefix);
    });

    // PDF independent settings bindings
    $(`#${prefix}_pdf_show_toc`).on('change', function () {
        settings.pdfShowToc = $(this).is(':checked');
        saveSettings();
        $(`#${other}_pdf_show_toc`).prop('checked', settings.pdfShowToc);
    });

    $(`#${prefix}_pdf_show_avatar`).on('change', function () {
        settings.pdfShowAvatar = $(this).is(':checked');
        saveSettings();
        $(`#${other}_pdf_show_avatar`).prop('checked', settings.pdfShowAvatar);
    });

    $(`#${prefix}_pdf_page_structure`).on('change', function () {
        settings.pdfPageStructure = $(this).val() === 'continuous' ? 'continuous' : 'paged';
        saveSettings();
        $(`#${other}_pdf_page_structure`).val(settings.pdfPageStructure);
    });

    $(`#${prefix}_pdf_collapse_mode`).on('change', function () {
        const val = $(this).val();
        settings.pdfCollapseMode = ['hide', 'inline', 'appendix'].includes(val) ? val : 'inline';
        saveSettings();
        $(`#${other}_pdf_collapse_mode`).val(settings.pdfCollapseMode);
    });

    $(`#${prefix}_pdf_divider_mode`).on('change', function () {
        const val = $(this).val();
        settings.pdfLayerDividerMode = ['layer', 'number', 'line', 'none'].includes(val) ? val : 'layer';
        saveSettings();
        $(`#${other}_pdf_divider_mode`).val(settings.pdfLayerDividerMode);
    });

    $(`#${prefix}_pdf_default_theme`).on('change', function () {
        settings.pdfDefaultTheme = normalizeHtmlThemeId($(this).val());
        saveSettings();
        $(`#${other}_pdf_default_theme`).val(settings.pdfDefaultTheme);
        refreshThemePreviewUI(prefix);
        refreshThemePreviewUI(other);
    });

    const applyPdfFontModeUI = (targetPrefix, mode) => {
        $(`#${targetPrefix}_pdf_tavern_font_box`).toggle(mode === 'tavern');
        $(`#${targetPrefix}_pdf_custom_font_box`).toggle(mode === 'custom');
        if (mode === 'tavern') {
            refreshTavernFontUI(targetPrefix);
        }
    };

    $(`#${prefix}_pdf_font_mode`).on('change', function () {
        const val = $(this).val();
        settings.pdfFontMode = PDF_FONT_MODES.includes(val) ? val : 'tavern';
        saveSettings();
        applyPdfFontModeUI(prefix, settings.pdfFontMode);
        $(`#${other}_pdf_font_mode`).val(settings.pdfFontMode);
        applyPdfFontModeUI(other, settings.pdfFontMode);
    });

    $(`#${prefix}_pdf_custom_font_upload_btn`).on('click', () => {
        $(`#${prefix}_pdf_custom_font_file`).trigger('click');
    });

    const syncCustomFontFileStatus = (fileName) => {
        ['pce_panel', 'pce_popup'].forEach(p => {
            $(`#${p}_pdf_custom_font_file_status`).text(fileName ? `已选择：${fileName}` : '未上传本地字体文件');
            $(`#${p}_pdf_custom_font_clear_btn`).toggle(Boolean(fileName));
        });
    };

    $(`#${prefix}_pdf_custom_font_file`).on('change', async function () {
        const file = this.files && this.files[0];
        if (!file) return;
        try {
            const saved = await saveCustomPdfFontFile(file);
            if (saved) {
                settings.pdfCustomFontName = saved.name;
                saveSettings();
                syncCustomFontFileStatus(saved.name);
                toastr.success(`已加载 PDF 字体文件：${saved.name}`);
            }
        } catch (err) {
            toastr.error(`读取字体文件失败：${err?.message || err}`);
        } finally {
            this.value = '';
        }
    });

    $(`#${prefix}_pdf_custom_font_clear_btn`).on('click', async () => {
        await clearCustomPdfFontFile();
        settings.pdfCustomFontName = '';
        saveSettings();
        syncCustomFontFileStatus('');
        toastr.info('已清除本地上传的 PDF 字体文件');
    });

    $(`#${prefix}_pdf_redetect_font`).on('click', () => {
        refreshTavernFontUI(prefix);
        refreshTavernFontUI(other);
    });

    $(`#${prefix}_pdf_custom_font_import`).on('input change', function () {
        settings.pdfCustomFontImport = $(this).val();
        saveSettings();
        const $other = $(`#${other}_pdf_custom_font_import`);
        if ($other.length && $other.val() !== settings.pdfCustomFontImport) {
            $other.val(settings.pdfCustomFontImport);
        }
    });

    $(`#${prefix}_pdf_custom_font_family`).on('input change', function () {
        settings.pdfCustomFontFamily = $(this).val();
        saveSettings();
        const $other = $(`#${other}_pdf_custom_font_family`);
        if ($other.length && $other.val() !== settings.pdfCustomFontFamily) {
            $other.val(settings.pdfCustomFontFamily);
        }
    });

    $(`#${prefix}_pdf_fallback_font`).on('input change', function () {
        settings.pdfFallbackFont = $(this).val();
        saveSettings();
        const $other = $(`#${other}_pdf_fallback_font`);
        if ($other.length && $other.val() !== settings.pdfFallbackFont) {
            $other.val(settings.pdfFallbackFont);
        }
    });

    $(`#${prefix}_pdf_sync_from_html`).on('click', () => {
        settings.pdfShowToc = settings.htmlShowToc !== false;
        settings.pdfShowAvatar = settings.htmlShowAvatar === true;
        settings.pdfLayerDividerMode = ['layer', 'number', 'line', 'none'].includes(settings.htmlLayerDividerMode)
            ? settings.htmlLayerDividerMode
            : 'layer';
        settings.pdfDefaultTheme = normalizeHtmlThemeId(settings.htmlDefaultTheme);
        settings.pdfFontMode = settings.htmlFontMode === 'custom' ? 'custom' : 'tavern';
        settings.pdfCustomFontImport = settings.htmlCustomFontImport || '';
        settings.pdfCustomFontFamily = settings.htmlCustomFontFamily || '';
        settings.pdfFallbackFont = settings.htmlFallbackFont ?? DEFAULT_FALLBACK_FONT;
        saveSettings();

        ['pce_panel', 'pce_popup'].forEach(p => {
            $(`#${p}_pdf_show_toc`).prop('checked', settings.pdfShowToc);
            $(`#${p}_pdf_show_avatar`).prop('checked', settings.pdfShowAvatar);
            $(`#${p}_pdf_divider_mode`).val(settings.pdfLayerDividerMode);
            $(`#${p}_pdf_default_theme`).val(settings.pdfDefaultTheme);
            $(`#${p}_pdf_font_mode`).val(settings.pdfFontMode);
            $(`#${p}_pdf_custom_font_import`).val(settings.pdfCustomFontImport);
            $(`#${p}_pdf_custom_font_family`).val(settings.pdfCustomFontFamily);
            $(`#${p}_pdf_fallback_font`).val(settings.pdfFallbackFont);
            applyPdfFontModeUI(p, settings.pdfFontMode);
            refreshThemePreviewUI(p);
        });
        toastr.info('已将 HTML 排版的目录、头像、分隔线、配色与字体设置同步到 PDF 排版');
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

    refreshTavernFontUI(prefix);
    refreshThemePreviewUI(prefix);
    renderUnifiedRulesList(`#${prefix}_rules_list`);
}

export function showExportDialog() {
    const html = `
    <div style="text-align:left;padding:6px;">
        <h3 style="margin-top:0;margin-bottom:8px;">导出美化存档</h3>
        ${buildFilterControlsHtml('pce_popup', { isPanel: false })}
        <div class="pce-footer-range">
            <span>导出范围：<strong id="pce_popup_footer_range_info">全部</strong></span>
            <button type="button" id="pce_popup_jump_range" class="pce-link-btn">调整范围</button>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:6px;flex-wrap:wrap;">
            <button id="pce_popup_md" class="menu_button">导出 MD</button>
            <button id="pce_popup_html" class="menu_button">导出 HTML</button>
            <button id="pce_popup_pdf" class="menu_button">导出 PDF</button>
        </div>
    </div>`;

    const ctx = SillyTavern.getContext();
    ctx.callGenericPopup(html, ctx.POPUP_TYPE.TEXT, '', { okButton: '关闭' });

    setTimeout(() => {
        bindFilterControlEvents('pce_popup');
        $('#pce_popup_html').on('click', exportAsHtml);
        $('#pce_popup_md').on('click', exportAsMarkdown);
        $('#pce_popup_pdf').on('click', exportAsPdf);
    }, 50);
}

export function mountExtensionSettingsPanel() {
    const panelHtml = `
    <div id="pretty_chat_exporter_settings" class="extension_container">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>ST-Prettier-Export</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content" style="padding:10px 4px;">
                ${buildFilterControlsHtml('pce_panel', { isPanel: true })}

                <div class="pce-footer-range">
                    <span>导出范围：<strong id="pce_panel_footer_range_info">全部</strong></span>
                    <button type="button" id="pce_panel_jump_range" class="pce-link-btn">调整范围</button>
                </div>
                <div style="display:flex;gap:6px;margin-top:6px;">
                    <button id="pce_panel_md" class="menu_button" style="flex:1;white-space:nowrap;">导出 MD</button>
                    <button id="pce_panel_html" class="menu_button" style="flex:1;white-space:nowrap;">导出 HTML</button>
                    <button id="pce_panel_pdf" class="menu_button" style="flex:1;white-space:nowrap;">导出 PDF</button>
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
    $('#pce_panel_pdf').on('click', exportAsPdf);

    $('#pretty_chat_exporter_settings .inline-drawer-toggle').on('click', () => {
        setTimeout(() => {
            const $content = $('#pretty_chat_exporter_settings .inline-drawer-content');
            if ($content.is(':visible')) {
                renderUnifiedRulesList('#pce_panel_rules_list');
                refreshTavernFontUI('pce_panel');
                refreshThemePreviewUI('pce_panel');
            }
        }, 60);
    });

    bindFilterControlEvents('pce_panel');
    checkRemoteVersion();
}
