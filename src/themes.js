import { settings } from './settings.js';
import {
    parseRgbString,
    resolveCssColorToRgba,
    blendRgbaOverRgb,
    mixRgb,
    rgbColorDistance,
    getRelativeLuminance,
    getContrastRatio,
    rgbToHex,
} from './utils.js';

export const HTML_THEME_PRESETS = [
    {
        id: 'tavern',
        label: '匹配当前酒馆配色',
        shortLabel: '酒馆配色'
    },
    {
        id: 'light',
        label: '浅色（经典白）',
        shortLabel: '浅色',
        vars: {
            bg: '#ffffff',
            text: '#1a1a1a',
            muted: '#666666',
            border: '#e0e0e0',
            userBg: '#f6f6f6',
            accent: '#1a1a1a',
            quote: '#3b5978',
            em: 'inherit',
            drawerBg: 'rgba(255,255,255,0.97)'
        }
    },
    {
        id: 'dark',
        label: '深色（经典黑）',
        shortLabel: '深色',
        vars: {
            bg: '#141414',
            text: '#e2e2e2',
            muted: '#888888',
            border: '#2e2e2e',
            userBg: '#1e1e1e',
            accent: '#e2e2e2',
            quote: '#8ab4d8',
            em: 'inherit',
            drawerBg: 'rgba(20,20,20,0.97)'
        }
    },
    {
        id: 'sepia',
        label: '羊皮纸（暖调护眼）',
        shortLabel: '羊皮纸',
        vars: {
            bg: '#f7f1e3',
            text: '#3c2f24',
            muted: '#7d6c5a',
            border: '#e2d6be',
            userBg: '#efe6d2',
            accent: '#9c6644',
            quote: '#8c5332',
            em: '#6b4c35',
            drawerBg: 'rgba(247,241,227,0.97)'
        }
    },
    {
        id: 'matcha',
        label: '青瓷绿（清新护眼）',
        shortLabel: '青瓷绿',
        vars: {
            bg: '#edf3ee',
            text: '#233329',
            muted: '#617869',
            border: '#cfdcd2',
            userBg: '#e2ece4',
            accent: '#417556',
            quote: '#356b4b',
            em: '#365f47',
            drawerBg: 'rgba(237,243,238,0.97)'
        }
    },
    {
        id: 'sakura',
        label: '绯樱（柔和粉调）',
        shortLabel: '绯樱',
        vars: {
            bg: '#fbf3f5',
            text: '#3b282e',
            muted: '#876b74',
            border: '#ebd8de',
            userBg: '#f4e7eb',
            accent: '#b85c75',
            quote: '#a84762',
            em: '#8f475b',
            drawerBg: 'rgba(251,243,245,0.97)'
        }
    },
    {
        id: 'slate',
        label: '静谧夜蓝（深蓝夜读）',
        shortLabel: '夜蓝',
        vars: {
            bg: '#161b26',
            text: '#d6deeb',
            muted: '#7f8ea3',
            border: '#293244',
            userBg: '#1d2433',
            accent: '#7aa2f7',
            quote: '#7aa2f7',
            em: '#a9b8d9',
            drawerBg: 'rgba(22,27,38,0.97)'
        }
    },
    {
        id: 'forest',
        label: '墨林（深绿夜读）',
        shortLabel: '墨林',
        vars: {
            bg: '#131c18',
            text: '#d5e3db',
            muted: '#7b9386',
            border: '#26372f',
            userBg: '#192520',
            accent: '#6bbf92',
            quote: '#6bbf92',
            em: '#96c9ad',
            drawerBg: 'rgba(19,28,24,0.97)'
        }
    }
];

export function normalizeHtmlThemeId(themeId) {
    return HTML_THEME_PRESETS.some(item => item.id === themeId) ? themeId : 'light';
}

export function normalizeDotRailMinWidth(val) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return 900;
    return Math.max(480, Math.min(3840, n));
}

export function detectTavernThemeColors() {
    const bodyTextEl = document.querySelector('#chat .mes_text') || document.querySelector('#chat') || document.body;
    const rawText = resolveCssColorToRgba('var(--SmartThemeBodyColor)')
        || (bodyTextEl ? parseRgbString(getComputedStyle(bodyTextEl).color) : null)
        || { r: 220, g: 220, b: 220, a: 1 };

    const isDark = getRelativeLuminance(rawText) > 0.45;
    let baseCanvas = isDark ? { r: 20, g: 20, b: 24, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };

    for (const el of [document.body, document.querySelector('#bg1'), document.querySelector('#bg_custom')]) {
        if (!el) continue;
        const bg = parseRgbString(getComputedStyle(el).backgroundColor);
        if (bg && bg.a > 0.05) {
            baseCanvas = blendRgbaOverRgb(bg, baseCanvas);
            break;
        }
    }

    const chatSurfaceRaw = resolveCssColorToRgba('var(--SmartThemeChatTintColor)');
    const blurSurfaceRaw = resolveCssColorToRgba('var(--SmartThemeBlurTintColor)');
    const chatEl = document.querySelector('#chat') || document.querySelector('#sheld');
    const chatElBg = chatEl ? parseRgbString(getComputedStyle(chatEl).backgroundColor) : null;

    let bgRgb = baseCanvas;
    const surfaceCandidate = (chatSurfaceRaw && chatSurfaceRaw.a > 0.01)
        ? chatSurfaceRaw
        : ((blurSurfaceRaw && blurSurfaceRaw.a > 0.01) ? blurSurfaceRaw : chatElBg);
    if (surfaceCandidate && surfaceCandidate.a > 0.01) {
        bgRgb = blendRgbaOverRgb(surfaceCandidate, bgRgb);
    }

    const botMesRaw = resolveCssColorToRgba('var(--SmartThemeBotMesBlurTintColor)');
    const botMesEl = document.querySelector('#chat .mes[is_user="false"]');
    const botMesCandidate = (botMesRaw && botMesRaw.a > 0.01)
        ? botMesRaw
        : (botMesEl ? parseRgbString(getComputedStyle(botMesEl).backgroundColor) : null);
    if (botMesCandidate && botMesCandidate.a > 0.01) {
        bgRgb = blendRgbaOverRgb(botMesCandidate, bgRgb);
    }

    const textRgb = blendRgbaOverRgb(rawText, bgRgb);

    const userMesRaw = resolveCssColorToRgba('var(--SmartThemeUserMesBlurTintColor)');
    const userMesEl = document.querySelector('#chat .mes[is_user="true"]');
    const userMesCandidate = (userMesRaw && userMesRaw.a > 0.01)
        ? userMesRaw
        : (userMesEl ? parseRgbString(getComputedStyle(userMesEl).backgroundColor) : null);
    let userBgRgb = (userMesCandidate && userMesCandidate.a > 0.01)
        ? blendRgbaOverRgb(userMesCandidate, bgRgb)
        : mixRgb(textRgb, bgRgb, 0.06);
    if (rgbColorDistance(userBgRgb, bgRgb) < 12) {
        userBgRgb = mixRgb(textRgb, bgRgb, 0.07);
    }

    const quoteRaw = resolveCssColorToRgba('var(--SmartThemeQuoteColor)') || resolveCssColorToRgba('var(--SmartThemeUnderlineColor)');
    let accentRgb = textRgb;
    if (quoteRaw && quoteRaw.a > 0.05) {
        const candidate = blendRgbaOverRgb(quoteRaw, bgRgb);
        if (getContrastRatio(candidate, bgRgb) >= 2.0) {
            accentRgb = candidate;
        }
    }

    const emRaw = resolveCssColorToRgba('var(--SmartThemeEmColor)')
        || (document.querySelector('#chat .mes_text em') ? parseRgbString(getComputedStyle(document.querySelector('#chat .mes_text em')).color) : null);
    let emCss = 'inherit';
    if (emRaw && emRaw.a > 0.05) {
        const candidate = blendRgbaOverRgb(emRaw, bgRgb);
        if (getContrastRatio(candidate, bgRgb) >= 2.5) {
            emCss = rgbToHex(candidate);
        }
    }

    const borderRaw = resolveCssColorToRgba('var(--SmartThemeBorderColor)');
    let borderRgb = (borderRaw && borderRaw.a > 0.05)
        ? blendRgbaOverRgb(borderRaw, bgRgb)
        : mixRgb(textRgb, bgRgb, 0.18);
    if (rgbColorDistance(borderRgb, bgRgb) < 10) {
        borderRgb = mixRgb(textRgb, bgRgb, 0.18);
    }

    const mutedRgb = mixRgb(textRgb, bgRgb, 0.58);

    return {
        isDark,
        vars: {
            bg: rgbToHex(bgRgb),
            text: rgbToHex(textRgb),
            muted: rgbToHex(mutedRgb),
            border: rgbToHex(borderRgb),
            userBg: rgbToHex(userBgRgb),
            accent: rgbToHex(accentRgb),
            quote: rgbToHex(accentRgb),
            em: emCss,
            drawerBg: `rgba(${bgRgb.r},${bgRgb.g},${bgRgb.b},0.97)`
        }
    };
}

export function buildHtmlThemeCssRule(selector, vars) {
    return `${selector} { --bg: ${vars.bg}; --text: ${vars.text}; --muted: ${vars.muted}; --border: ${vars.border}; --user-bg: ${vars.userBg}; --accent: ${vars.accent}; --quote: ${vars.quote || vars.accent}; --em: ${vars.em}; --drawer-bg: ${vars.drawerBg}; }`;
}

