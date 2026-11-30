export const EXT_NAME = new URL('..', import.meta.url).pathname.split('/').filter(Boolean).pop() || 'st-prettier-export';
export const EXT_PATH = `third-party/${EXT_NAME}`;

export const DEFAULT_FALLBACK_FONT = '"KingHwaOldSong", "Noto Serif SC", "Songti SC", serif';
export const DEFAULT_FALLBACK_FONT_IMPORT = '@import url("https://fontsapi.zeoseven.com/309/main/result.css");';

export const PDF_FONT_MODES = ['tavern', 'kinghwa', 'serif', 'kai', 'fangsong', 'sans', 'custom'];

export const defaultSettings = {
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
    exportIncludeUser: true,
    htmlShowToc: true,
    htmlEnableDotRail: true,
    htmlDotRailMinWidth: 900,
    htmlShowLayerDivider: true,
    htmlLayerDividerMode: '',
    htmlShowAvatar: false,
    htmlDefaultTheme: 'light',
    htmlFontMode: 'tavern',
    htmlFallbackFont: DEFAULT_FALLBACK_FONT,
    htmlCustomFontImport: '',
    htmlCustomFontFamily: '',
    pdfShowToc: true,
    pdfShowAvatar: false,
    pdfLayerDividerMode: 'layer',
    pdfDefaultTheme: 'sepia',
    pdfFontMode: 'tavern',
    pdfFallbackFont: DEFAULT_FALLBACK_FONT,
    pdfCustomFontImport: '',
    pdfCustomFontFamily: '',
    pdfCustomFontName: '',
    pdfPageStructure: 'paged',
    pdfCollapseMode: 'inline'
};


export const settings = {};

export function initSettings() {
    const context = SillyTavern.getContext();
    if (!context.extensionSettings[EXT_NAME]) {
        context.extensionSettings[EXT_NAME] = structuredClone(defaultSettings);
    }
    const merged = Object.assign({}, defaultSettings, context.extensionSettings[EXT_NAME]);
    merged.tagActions = Object.assign({}, defaultSettings.tagActions, merged.tagActions || {});
    merged.ruleActions = Object.assign({}, merged.ruleActions || {});
    merged.presetConfigs = Object.assign({}, merged.presetConfigs || {});
    if (!['layer', 'number', 'line', 'none'].includes(merged.htmlLayerDividerMode)) {
        merged.htmlLayerDividerMode = merged.htmlShowLayerDivider === false ? 'none' : 'layer';
    }
    if (!['layer', 'number', 'line', 'none'].includes(merged.pdfLayerDividerMode)) {
        merged.pdfLayerDividerMode = 'layer';
    }
    if (!['paged', 'continuous'].includes(merged.pdfPageStructure)) {
        merged.pdfPageStructure = 'paged';
    }
    if (!['hide', 'inline', 'appendix'].includes(merged.pdfCollapseMode)) {
        merged.pdfCollapseMode = 'inline';
    }
    if (!PDF_FONT_MODES.includes(merged.pdfFontMode)) {
        merged.pdfFontMode = 'tavern';
    }
    Object.assign(settings, merged);
    context.extensionSettings[EXT_NAME] = settings;
    return settings;
}

export function saveSettings() {
    SillyTavern.getContext().saveSettingsDebounced();
}

export function getActivePresetInfo(ctx = SillyTavern.getContext()) {
    const name = ctx.chatCompletionSettings?.preset_settings_openai || '';
    const presetsObj = ctx.chatCompletionSettings?.presets || {};
    const existingNames = new Set(Object.keys(presetsObj));
    if (name) existingNames.add(name);
    return { name, existingNames };
}

export function getBasePresetName(name) {
    return String(name || '')
        .replace(/[\s_-]*[vV]?\d+(?:\.\d+)*[a-zA-Z]?$/g, '')
        .replace(/[\s_-]*(?:\(\d+\)|\[\d+\]|测试|test|beta|alpha)$/gi, '')
        .trim()
        .toLowerCase();
}

export function syncPresetConfigs({ save = true } = {}) {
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
    }

    if (existingNames.size > 0) {
        Object.keys(settings.presetConfigs).forEach(k => {
            if (!existingNames.has(k)) {
                delete settings.presetConfigs[k];
                changed = true;
            }
        });
    }

    if (changed && save) saveSettings();
    return name ? settings.presetConfigs[name] : null;
}

