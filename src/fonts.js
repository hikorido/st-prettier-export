import { DEFAULT_FALLBACK_FONT, DEFAULT_FALLBACK_FONT_IMPORT, settings } from './settings.js';

const GENERIC_FONT_FAMILIES = new Set([
    'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy',
    'system-ui', '-apple-system', 'blinkmacsystemfont',
    'ui-sans-serif', 'ui-serif', 'ui-monospace', 'emoji', 'math', 'fangsong'
]);

const ICON_FONT_NAME_RE = /font\s*awesome|fontawesome|bootstrap-icons|material\s*icons|material\s*symbols|remixicon|ionicons|boxicons|tabler-icons|lucide|icomoon|glyphicons|feather/i;
const ICON_FONT_URL_RE = /bootstrap-icons|font-?awesome|fontawesome|material-?icons|material-?symbols|remixicon|ionicons|boxicons|tabler-icons|icomoon|glyphicons/i;

function isIconFontName(name) {
    return ICON_FONT_NAME_RE.test(String(name || ''));
}

function isIconFontUrl(url) {
    return ICON_FONT_URL_RE.test(String(url || ''));
}

function splitFontFamilyList(fontStr) {
    return String(fontStr || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
}

function stripFontQuotes(name) {
    return String(name || '').trim().replace(/^['"]+|['"]+$/g, '');
}

function mergeFontFamilies(primaryStr, fallbackStr) {
    const seen = new Set();
    const named = [];
    const generics = [];
    [...splitFontFamilyList(primaryStr), ...splitFontFamilyList(fallbackStr)].forEach(item => {
        const key = stripFontQuotes(item).toLowerCase();
        if (!key || seen.has(key) || isIconFontName(key)) return;
        seen.add(key);
        if (GENERIC_FONT_FAMILIES.has(key)) {
            generics.push(item);
        } else {
            named.push(item);
        }
    });
    const result = [...named, ...generics];
    return result.join(', ') || DEFAULT_FALLBACK_FONT;
}

export function normalizeCustomFontImport(rawInput) {
    const raw = String(rawInput || '').trim();
    if (!raw) {
        return { css: '', extractedFamily: '' };
    }
    const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let css = raw;
    if (lines.length > 0 && lines.every(l => /^https?:\/\/\S+$/i.test(l))) {
        css = lines.map(url => `@import url("${url}");`).join('\n');
    }
    let extractedFamily = '';
    const familyMatch = css.match(/font-family\s*:\s*(['"]?)([^'";\n}]+)\1/i);
    if (familyMatch && familyMatch[2]) {
        extractedFamily = familyMatch[2].trim();
    }
    return { css, extractedFamily };
}

function isLikelyFontStylesheetUrl(url, targetFamiliesSet) {
    const href = String(url || '').trim();
    if (!href || isIconFontUrl(href)) return false;
    if (/fonts\.googleapis|fonts\.gstatic|fonts\.bunny\.net|fonts\.loli\.net|fonts\.font\.im|typekit|font|cdn|jsdelivr|unpkg|zeoseven|baomitu|staticfile|bootcss|elemecdn|alicdn|onmicrosoft\.cn|rsms\.me|woff|css2|result\.css/i.test(href)) {
        return true;
    }
    if (targetFamiliesSet && targetFamiliesSet.size > 0) {
        const lowerHref = href.toLowerCase();
        for (const family of targetFamiliesSet) {
            const tokens = family.split(/[\s_-]+/).filter(t => t.length >= 3);
            if (tokens.some(t => lowerHref.includes(t))) {
                return true;
            }
        }
    }
    return false;
}

function pickTavernFontElement() {
    const candidates = [
        document.querySelector('#chat .mes_text'),
        document.querySelector('#chat .mes_text p'),
        document.querySelector('#chat'),
        document.body
    ].filter(Boolean);
    for (const el of candidates) {
        const ff = getComputedStyle(el).fontFamily || '';
        const hasNamed = splitFontFamilyList(ff).some(f => {
            const clean = stripFontQuotes(f).toLowerCase();
            return clean && !GENERIC_FONT_FAMILIES.has(clean) && !isIconFontName(clean);
        });
        if (hasNamed) return el;
    }
    return candidates[0] || null;
}

export function detectTavernFontInfo() {
    const targetEl = pickTavernFontElement();
    const targetFontFamily = targetEl ? (getComputedStyle(targetEl).fontFamily || '') : '';
    const bodyFontFamily = (document.body && targetEl !== document.body)
        ? (getComputedStyle(document.body).fontFamily || '')
        : '';
    const computedFontFamily = targetFontFamily
        ? (bodyFontFamily ? mergeFontFamilies(targetFontFamily, bodyFontFamily) : targetFontFamily)
        : bodyFontFamily;
    const families = splitFontFamilyList(computedFontFamily);
    const nonGenericFamilies = families.filter(f => {
        const clean = stripFontQuotes(f).toLowerCase();
        return clean && !GENERIC_FONT_FAMILIES.has(clean) && !isIconFontName(clean);
    });
    const primaryRaw = nonGenericFamilies[0] || families[0] || '';
    const primaryFont = stripFontQuotes(primaryRaw);
    const targetFamiliesSet = new Set(
        nonGenericFamilies.map(f => stripFontQuotes(f).toLowerCase()).filter(Boolean)
    );

    const importCssParts = [];
    const fontFaceCssParts = [];
    const seenImportUrls = new Set();
    const seenFontFaceCss = new Set();
    let hasOnlineImport = false;
    let hasFontFaceUrl = false;
    let hasRelativeFontFace = false;
    let hasLocalFontFace = false;

    if (targetFamiliesSet.size > 0) {
        const collectFromRules = (rules, baseHref, outState) => {
            if (!rules) return;
            for (const rule of rules) {
                if (rule.type === CSSRule.IMPORT_RULE && rule.href) {
                    const href = rule.href;
                    let inspected = false;
                    try {
                        if (rule.styleSheet && rule.styleSheet.cssRules) {
                            inspected = true;
                            const subState = {
                                imports: [],
                                fontFaces: [],
                                hasStyleRules: false,
                                hasFontFaceUrl: false,
                                hasRelativeFontFace: false,
                                hasLocalFontFace: false
                            };
                            collectFromRules(rule.styleSheet.cssRules, rule.styleSheet.href || baseHref, subState);
                            if (subState.fontFaces.length > 0 && !subState.hasStyleRules && /^https?:/i.test(href)) {
                                if (!seenImportUrls.has(href)) {
                                    seenImportUrls.add(href);
                                    outState.imports.push(`@import url("${href}");`);
                                    hasOnlineImport = true;
                                }
                            } else {
                                outState.imports.push(...subState.imports);
                                outState.fontFaces.push(...subState.fontFaces);
                                if (subState.hasFontFaceUrl) hasFontFaceUrl = true;
                                if (subState.hasRelativeFontFace) hasRelativeFontFace = true;
                                if (subState.hasLocalFontFace) hasLocalFontFace = true;
                            }
                        }
                    } catch (e) {
                        inspected = false;
                    }
                    if (!inspected && isLikelyFontStylesheetUrl(href, targetFamiliesSet) && !seenImportUrls.has(href)) {
                        seenImportUrls.add(href);
                        outState.imports.push(`@import url("${href}");`);
                        hasOnlineImport = true;
                    }
                } else if (rule.type === CSSRule.FONT_FACE_RULE) {
                    const ruleFamily = stripFontQuotes(rule.style?.getPropertyValue('font-family') || '').toLowerCase();
                    if (targetFamiliesSet.has(ruleFamily)) {
                        const srcVal = rule.style?.getPropertyValue('src') || '';
                        let cssText = rule.cssText || '';
                        const resolvedBase = baseHref || location.href;
                        if (/url\(/i.test(srcVal)) {
                            outState.hasFontFaceUrl = true;
                            cssText = cssText.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (m, q, u) => {
                                if (/^(data:|blob:|https?:)/i.test(u)) {
                                    return `url("${u}")`;
                                }
                                outState.hasRelativeFontFace = true;
                                try {
                                    return `url("${new URL(u, resolvedBase).href}")`;
                                } catch (e) {
                                    return m;
                                }
                            });
                        }
                        if (/local\(/i.test(srcVal)) {
                            outState.hasLocalFontFace = true;
                        }
                        if (cssText && !seenFontFaceCss.has(cssText)) {
                            seenFontFaceCss.add(cssText);
                            outState.fontFaces.push(cssText);
                        }
                    }
                } else {
                    if (rule.type === CSSRule.STYLE_RULE) {
                        outState.hasStyleRules = true;
                    }
                    if (rule.cssRules) {
                        collectFromRules(rule.cssRules, baseHref, outState);
                    }
                }
            }
        };

        const rootState = {
            imports: importCssParts,
            fontFaces: fontFaceCssParts,
            hasStyleRules: false,
            hasFontFaceUrl: false,
            hasRelativeFontFace: false,
            hasLocalFontFace: false
        };

        for (const sheet of document.styleSheets) {
            try {
                collectFromRules(sheet.cssRules, sheet.href || location.href, rootState);
            } catch (e) {
                if (sheet.href && isLikelyFontStylesheetUrl(sheet.href, targetFamiliesSet) && !seenImportUrls.has(sheet.href)) {
                    seenImportUrls.add(sheet.href);
                    importCssParts.push(`@import url("${sheet.href}");`);
                    hasOnlineImport = true;
                }
            }
        }

        // Fallback: scan raw CSS text in Custom CSS (#custom-style / powerUserSettings.custom_css)
        // in case @import was placed after other rules (which CSSOM drops from cssRules).
        const customCssSources = [
            document.querySelector('#custom-style')?.textContent || '',
            SillyTavern?.getContext?.()?.powerUserSettings?.custom_css || ''
        ];
        for (const rawCss of customCssSources) {
            if (!rawCss) continue;
            const strippedCss = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
            const importRe = /@import\s+(?:url\(\s*(['"]?)([^)'"]+)\1\s*\)|(['"])([^'"]+)\3)\s*[^;]*;/gi;
            let m;
            while ((m = importRe.exec(strippedCss)) !== null) {
                const href = (m[2] || m[4] || '').trim();
                if (!href || seenImportUrls.has(href)) continue;
                if (/^https?:/i.test(href) && isLikelyFontStylesheetUrl(href, targetFamiliesSet)) {
                    seenImportUrls.add(href);
                    importCssParts.push(`@import url("${href}");`);
                    hasOnlineImport = true;
                }
            }
        }

        if (rootState.hasFontFaceUrl) hasFontFaceUrl = true;
        if (rootState.hasRelativeFontFace) hasRelativeFontFace = true;
        if (rootState.hasLocalFontFace) hasLocalFontFace = true;

        // Check generic runtime-tracked FontFace instances (from any theme/helper script)
        for (const fam of targetFamiliesSet) {
            const tracked = trackedRuntimeFontFaces.get(fam);
            if (tracked && tracked.size > 0) {
                hasFontFaceUrl = true;
                for (const cssText of tracked) {
                    if (!seenFontFaceCss.has(cssText)) {
                        seenFontFaceCss.add(cssText);
                        fontFaceCssParts.push(cssText);
                    }
                }
            }
        }
    }

    let hasLoadedRuntimeFace = false;
    if (!hasOnlineImport && !hasFontFaceUrl && !hasLocalFontFace && targetFamiliesSet.size > 0) {
        try {
            for (const face of document.fonts || []) {
                if (face.status === 'loaded' && targetFamiliesSet.has(stripFontQuotes(face.family).toLowerCase())) {
                    hasLoadedRuntimeFace = true;
                    break;
                }
            }
        } catch {}
    }

    let sourceLabel = '本地 / 系统默认字体';
    if (hasOnlineImport) {
        sourceLabel = '在线样式导入 (@import)，导出时将自动附带';
    } else if (hasFontFaceUrl && hasRelativeFontFace) {
        sourceLabel = '酒馆内置/本地 @font-face（脱离酒馆环境时将使用 Fallback 字体）';
    } else if (hasFontFaceUrl) {
        sourceLabel = '在线 @font-face 导入，导出时将自动附带';
    } else if (hasLocalFontFace) {
        sourceLabel = '本地 @font-face / 系统字体';
    } else if (hasLoadedRuntimeFace) {
        sourceLabel = '主题/脚本动态注入字体（无法提取源文件，脱离酒馆后将使用 Fallback 字体）';
    }

    const hmOverlay = getActiveHmFontOverlay(computedFontFamily);
    if (hmOverlay) {
        const cleanedComputed = replaceHmAliasesInFontFamily(computedFontFamily, hmOverlay.families);
        const finalImports = [...hmOverlay.imports, ...importCssParts];
        const finalFontFaces = [...hmOverlay.fontFaces, ...fontFaceCssParts];
        const dedupImports = [...new Set(finalImports)];
        const dedupFontFaces = [...new Set(finalFontFaces)];
        return {
            computedFontFamily: cleanedComputed,
            primaryFont: hmOverlay.primaryFont || primaryFont || '未检测到特定字体',
            sourceLabel: hmOverlay.sourceLabel || sourceLabel,
            importedCss: [...dedupImports, ...dedupFontFaces].join('\n')
        };
    }

    return {
        computedFontFamily,
        primaryFont: primaryFont || '未检测到特定字体',
        sourceLabel,
        importedCss: [...importCssParts, ...fontFaceCssParts].join('\n')
    };
}


const trackedRuntimeFontFaces = new Map();
export function installFontFaceTracker() {
    if (typeof window.FontFace === 'function' && !window.FontFace.__pceTracked) {
        const NativeFontFace = window.FontFace;
        const TrackedFontFace = function (family, source, descriptors) {
            const instance = new NativeFontFace(family, source, descriptors);
            try {
                const cleanName = stripFontQuotes(family);
                const cleanKey = cleanName.toLowerCase();
                if (cleanKey && typeof source === 'string' && /url\(\s*['"]?https?:/i.test(source)) {
                    const parts = [`font-family: "${cleanName}"`, `src: ${source}`];
                    if (descriptors && typeof descriptors === 'object') {
                        if (descriptors.style) parts.push(`font-style: ${descriptors.style}`);
                        if (descriptors.weight) parts.push(`font-weight: ${descriptors.weight}`);
                        if (descriptors.stretch) parts.push(`font-stretch: ${descriptors.stretch}`);
                        if (descriptors.unicodeRange) parts.push(`unicode-range: ${descriptors.unicodeRange}`);
                        if (descriptors.display) parts.push(`font-display: ${descriptors.display}`);
                    }
                    if (!trackedRuntimeFontFaces.has(cleanKey)) {
                        trackedRuntimeFontFaces.set(cleanKey, new Set());
                    }
                    trackedRuntimeFontFaces.get(cleanKey).add(`@font-face { ${parts.join('; ')}; }`);
                }
            } catch {}
            return instance;
        };
        TrackedFontFace.prototype = NativeFontFace.prototype;
        Object.setPrototypeOf(TrackedFontFace, NativeFontFace);
        TrackedFontFace.__pceTracked = true;
        window.FontFace = TrackedFontFace;
    }
}

let cachedHmFontOverlay = null;
const fetchedCssFamilyCache = new Map();

function hasHmRuntimeFont(fontFamilyStr) {
    return /HMFont_/i.test(String(fontFamilyStr || '')) || Boolean(document.getElementById('hm-font-overrides'));
}

function replaceHmAliasesInFontFamily(fontFamilyStr, resolvedFamilies) {
    const parts = splitFontFamilyList(fontFamilyStr).filter(item => {
        const clean = stripFontQuotes(item);
        return clean && !/^HMFont_/i.test(clean);
    });
    const resolvedStr = (resolvedFamilies || []).join(', ');
    return mergeFontFamilies(resolvedStr, parts.join(', '));
}

function getActiveHmFontOverlay(computedFontFamily) {
    if (!hasHmRuntimeFont(computedFontFamily) || !cachedHmFontOverlay) {
        return null;
    }
    return cachedHmFontOverlay;
}

function readHmFontFilesDb() {
    return new Promise(resolve => {
        if (typeof indexedDB === 'undefined') {
            resolve(null);
            return;
        }
        let settled = false;
        let db = null;
        const done = val => {
            if (settled) return;
            settled = true;
            try { db?.close(); } catch {}
            resolve(val);
        };
        const timer = setTimeout(() => done(null), 1500);
        try {
            const req = indexedDB.open('hm-font-files', 1);
            req.onupgradeneeded = event => {
                if (event.oldVersion === 0) {
                    try { req.transaction?.abort(); } catch {}
                    clearTimeout(timer);
                    done(null);
                }
            };
            req.onerror = () => {
                clearTimeout(timer);
                done(null);
            };
            req.onblocked = () => {
                clearTimeout(timer);
                done(null);
            };
            req.onsuccess = () => {
                db = req.result;
                if (!db.objectStoreNames.contains('files')) {
                    clearTimeout(timer);
                    done(null);
                    return;
                }
                try {
                    const tx = db.transaction('files', 'readonly');
                    const store = tx.objectStore('files');
                    const getReq = store.get('current');
                    tx.oncomplete = () => {
                        clearTimeout(timer);
                        done(getReq.result || null);
                    };
                    tx.onerror = () => {
                        clearTimeout(timer);
                        done(null);
                    };
                    tx.onabort = () => {
                        clearTimeout(timer);
                        done(null);
                    };
                } catch {
                    clearTimeout(timer);
                    done(null);
                }
            };
        } catch {
            clearTimeout(timer);
            done(null);
        }
    });
}

async function fetchFontFamilyFromCssUrl(url) {
    if (fetchedCssFamilyCache.has(url)) {
        return fetchedCssFamilyCache.get(url);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) {
            fetchedCssFamilyCache.set(url, '');
            return '';
        }
        const text = await res.text();
        const match = text.match(/@font-face\s*\{[^}]*?font-family\s*:\s*(['"]?)([^'";\n}]+)\1/i);
        const family = match && match[2] ? match[2].trim() : '';
        fetchedCssFamilyCache.set(url, family);
        return family;
    } catch {
        fetchedCssFamilyCache.set(url, '');
        return '';
    } finally {
        clearTimeout(timer);
    }
}

async function resolveHmNetworkInput(rawInput, roleLabel) {
    const raw = String(rawInput || '').trim();
    if (!raw) return { imports: [], fontFaces: [], family: '' };

    if (/^https?:\/\/\S+$/i.test(raw)) {
        if (/\.(?:woff2?|ttf|otf)(?:\?.*)?$/i.test(raw)) {
            const alias = `HMExport_${roleLabel}`;
            return {
                imports: [],
                fontFaces: [`@font-face { font-family: "${alias}"; src: url("${raw}"); font-display: swap; }`],
                family: alias,
                kind: 'fontface'
            };
        }
        const family = await fetchFontFamilyFromCssUrl(raw);
        return {
            imports: [`@import url("${raw}");`],
            fontFaces: [],
            family,
            kind: 'import'
        };
    }

    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, '');
    const imports = [];
    const importRe = /@import\s+(?:url\(\s*(['"]?)([^)'"]+)\1\s*\)|(['"])([^'"]+)\3)\s*[^;]*;/gi;
    let m;
    while ((m = importRe.exec(stripped)) !== null) {
        const href = (m[2] || m[4] || '').trim();
        if (href && /^https?:/i.test(href) && !isIconFontUrl(href)) {
            imports.push(`@import url("${href}");`);
        }
    }

    const fontFaces = [];
    const fontFaceRe = /@font-face\s*\{[\s\S]*?\}/gi;
    while ((m = fontFaceRe.exec(stripped)) !== null) {
        fontFaces.push(m[0]);
    }

    let family = '';
    const ffMatch = stripped.match(/font-family\s*:\s*([^;\n}]+)/i);
    if (ffMatch && ffMatch[1]) {
        const firstNamed = splitFontFamilyList(ffMatch[1]).find(f => {
            const clean = stripFontQuotes(f).toLowerCase();
            return clean && !GENERIC_FONT_FAMILIES.has(clean) && !isIconFontName(clean);
        });
        if (firstNamed) family = stripFontQuotes(firstNamed);
    }
    if (!family && imports.length > 0) {
        const firstUrlMatch = imports[0].match(/url\("([^"]+)"\)/i);
        if (firstUrlMatch && firstUrlMatch[1]) {
            family = await fetchFontFamilyFromCssUrl(firstUrlMatch[1]);
        }
    }

    return {
        imports,
        fontFaces,
        family,
        kind: imports.length > 0 ? 'import' : (fontFaces.length > 0 ? 'fontface' : '')
    };
}

export async function resolveHmThemeFonts() {
    const targetEl = pickTavernFontElement();
    const targetFF = targetEl ? (getComputedStyle(targetEl).fontFamily || '') : '';
    const bodyFF = document.body ? (getComputedStyle(document.body).fontFamily || '') : '';
    if (!hasHmRuntimeFont(targetFF) && !hasHmRuntimeFont(bodyFF)) {
        cachedHmFontOverlay = null;
        return null;
    }
    const stored = await readHmFontFilesDb();
    if (!stored) {
        cachedHmFontOverlay = null;
        return null;
    }

    const slotsToResolve = [
        { role: 'western', setting: stored?.western?.setting },
        { role: 'primary', setting: stored?.setting }
    ];
    const families = [];
    const imports = [];
    const fontFaces = [];
    let hasImport = false;
    let hasFontFace = false;
    let hasSystem = false;
    let hasUpload = false;

    for (const { role, setting } of slotsToResolve) {
        if (!setting || setting.type === 'default') continue;
        if (setting.type === 'system' && setting.family) {
            families.push(`"${setting.family}"`);
            hasSystem = true;
        } else if (setting.type === 'upload') {
            hasUpload = true;
        } else if (setting.type === 'network' && setting.url) {
            const res = await resolveHmNetworkInput(setting.url, role);
            if (res.family) families.push(`"${res.family}"`);
            imports.push(...res.imports);
            fontFaces.push(...res.fontFaces);
            if (res.kind === 'import') hasImport = true;
            else if (res.kind === 'fontface') hasFontFace = true;
        }
    }

    if (families.length === 0 && imports.length === 0 && fontFaces.length === 0 && !hasUpload) {
        cachedHmFontOverlay = null;
        return null;
    }

    const primaryResolved = families.map(f => stripFontQuotes(f)).filter(Boolean);
    let sourceLabel = '';
    if (hasImport) {
        sourceLabel = '晦明主题 · 在线样式导入 (@import)，导出时将自动附带';
    } else if (hasFontFace) {
        sourceLabel = '晦明主题 · 在线 @font-face 导入，导出时将自动附带';
    } else if (hasUpload) {
        sourceLabel = '晦明主题 · 本地上传字体（脱离酒馆环境时将使用 Fallback 字体）';
    } else if (hasSystem) {
        sourceLabel = '晦明主题 · 本机字体';
    }

    cachedHmFontOverlay = {
        families,
        imports,
        fontFaces,
        primaryFont: primaryResolved.join(' / '),
        sourceLabel
    };
    return cachedHmFontOverlay;
}

export const PDF_FONT_PRESETS = [
    {
        id: 'tavern',
        label: '匹配当前酒馆字体',
        family: '',
        importCss: ''
    },
    {
        id: 'kinghwa',
        label: '京华老宋（经典小说衬线）',
        family: '"KingHwaOldSong", "Songti SC", "STSongti-SC-Regular", "Noto Serif SC", "SimSun", serif',
        importCss: DEFAULT_FALLBACK_FONT_IMPORT
    },
    {
        id: 'serif',
        label: '经典宋体 / 思源宋体（书卷衬线）',
        family: '"Songti SC", "STSongti-SC-Regular", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", "NSimSun", serif',
        importCss: ''
    },
    {
        id: 'kai',
        label: '传统楷体 / 霞鹜文楷（温润楷书）',
        family: '"Kaiti SC", "STKaitiSC-Regular", "STKaiti", "KaiTi", "LXGW WenKai", "DFKai-SB", serif',
        importCss: '@import url("https://fontsapi.zeoseven.com/292/main/result.css");'
    },
    {
        id: 'fangsong',
        label: '古籍仿宋（清雅古风）',
        family: '"STFangsong", "FangSong", "FangSong_GB2312", "Songti SC", serif',
        importCss: ''
    },
    {
        id: 'sans',
        label: '现代黑体 / 苹方（清爽无衬线）',
        family: '"PingFang SC", "Heiti SC", "STHeitiSC-Light", "Microsoft YaHei", "Noto Sans SC", "Source Han Sans SC", sans-serif',
        importCss: ''
    },
    {
        id: 'custom',
        label: '自定义字体（上传字体文件 / 在线导入）',
        family: '',
        importCss: ''
    }
];

const PCE_PDF_FONT_DB = 'pce-pdf-font-db';
const PCE_PDF_FONT_STORE = 'files';
const PCE_PDF_FONT_KEY = 'custom_pdf_font';
let cachedCustomPdfFont = null;

function openPcePdfFontDb() {
    return new Promise(resolve => {
        if (typeof indexedDB === 'undefined') {
            resolve(null);
            return;
        }
        try {
            const req = indexedDB.open(PCE_PDF_FONT_DB, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(PCE_PDF_FONT_STORE)) {
                    db.createObjectStore(PCE_PDF_FONT_STORE);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

export async function saveCustomPdfFontFile(file) {
    if (!file) return null;
    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    const record = {
        name: String(file.name || 'custom-font.ttf'),
        bytes,
        updatedAt: Date.now()
    };
    cachedCustomPdfFont = record;
    const db = await openPcePdfFontDb();
    if (db) {
        await new Promise(resolve => {
            try {
                const tx = db.transaction(PCE_PDF_FONT_STORE, 'readwrite');
                tx.objectStore(PCE_PDF_FONT_STORE).put(record, PCE_PDF_FONT_KEY);
                tx.oncomplete = () => { try { db.close(); } catch {} resolve(); };
                tx.onerror = () => { try { db.close(); } catch {} resolve(); };
            } catch {
                try { db.close(); } catch {}
                resolve();
            }
        });
    }
    return record;
}

export async function readCustomPdfFontFile() {
    if (cachedCustomPdfFont && cachedCustomPdfFont.bytes?.byteLength > 0) {
        return cachedCustomPdfFont;
    }
    const db = await openPcePdfFontDb();
    if (!db) return null;
    return new Promise(resolve => {
        try {
            const tx = db.transaction(PCE_PDF_FONT_STORE, 'readonly');
            const getReq = tx.objectStore(PCE_PDF_FONT_STORE).get(PCE_PDF_FONT_KEY);
            tx.oncomplete = () => {
                try { db.close(); } catch {}
                const res = getReq.result || null;
                if (res && res.bytes) {
                    res.bytes = res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes);
                    cachedCustomPdfFont = res;
                    resolve(res);
                } else {
                    resolve(null);
                }
            };
            tx.onerror = () => { try { db.close(); } catch {} resolve(null); };
        } catch {
            try { db.close(); } catch {}
            resolve(null);
        }
    });
}

export async function clearCustomPdfFontFile() {
    cachedCustomPdfFont = null;
    const db = await openPcePdfFontDb();
    if (!db) return;
    await new Promise(resolve => {
        try {
            const tx = db.transaction(PCE_PDF_FONT_STORE, 'readwrite');
            tx.objectStore(PCE_PDF_FONT_STORE).delete(PCE_PDF_FONT_KEY);
            tx.oncomplete = () => { try { db.close(); } catch {} resolve(); };
            tx.onerror = () => { try { db.close(); } catch {} resolve(); };
        } catch {
            try { db.close(); } catch {}
            resolve();
        }
    });
}

async function extractBinaryFromHmStoredSlot(slot) {
    if (!slot) return null;
    const candidates = [slot.data, slot.buffer, slot.file, slot.blob, slot.arrayBuffer];
    for (const c of candidates) {
        if (!c) continue;
        try {
            if (c instanceof Uint8Array && c.byteLength > 64) return c;
            if (c instanceof ArrayBuffer && c.byteLength > 64) return new Uint8Array(c);
            if (ArrayBuffer.isView(c) && c.byteLength > 64) {
                return new Uint8Array(c.buffer, c.byteOffset, c.byteLength);
            }
            if (typeof c.arrayBuffer === 'function') {
                const ab = await c.arrayBuffer();
                if (ab && ab.byteLength > 64) return new Uint8Array(ab);
            }
            if (typeof c === 'string' && /^data:[^;]+;base64,/i.test(c)) {
                const b64 = c.slice(c.indexOf(';base64,') + 8);
                const bin = atob(b64);
                if (bin.length > 64) {
                    const out = new Uint8Array(bin.length);
                    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
                    return out;
                }
            }
        } catch {}
    }
    return null;
}

async function tryFetchDirectFontBytes(rawInput) {
    const raw = String(rawInput || '').trim();
    if (!raw) return null;
    let url = '';
    if (/^https?:\/\/\S+\.(?:ttf|otf|ttc|woff)(?:\?\S*)?$/i.test(raw)) {
        url = raw;
    } else {
        const m = raw.match(/url\(\s*(['"]?)(https?:\/\/[^)'"]+\.(?:ttf|otf|ttc|woff)(?:\?[^)'"]*)?)\1\s*\)/i);
        if (m && m[2]) url = m[2];
    }
    if (!url) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return null;
        const ab = await res.arrayBuffer();
        return ab && ab.byteLength > 64 ? new Uint8Array(ab) : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

export async function ensurePdfFontLoadedInDom(bodyFontFamily, importedCss, customFontBytes = null) {
    if ( typeof document === 'undefined' ) return bodyFontFamily;
    let activeFamily = bodyFontFamily;

    if (customFontBytes && customFontBytes.byteLength > 64 && typeof window.FontFace === 'function') {
        try {
            const alias = 'PCE_Custom_PDF_Font';
            const ab = customFontBytes.buffer.slice(
                customFontBytes.byteOffset,
                customFontBytes.byteOffset + customFontBytes.byteLength
            );
            const face = new window.FontFace(alias, ab);
            await face.load();
            document.fonts.add(face);
            activeFamily = mergeFontFamilies(`"${alias}"`, activeFamily);
        } catch {}
    }

    if (importedCss) {
        let styleEl = document.getElementById('pce_pdf_font_loader_style');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'pce_pdf_font_loader_style';
            document.head.appendChild(styleEl);
        }
        if (styleEl.textContent !== importedCss) {
            styleEl.textContent = importedCss;
        }
    }

    if (document.fonts && typeof document.fonts.load === 'function') {
        const families = splitFontFamilyList(activeFamily)
            .map(f => stripFontQuotes(f))
            .filter(f => f && !GENERIC_FONT_FAMILIES.has(f.toLowerCase()) && !isIconFontName(f));
        const sampleText = '上官渡景和年间夜雨未歇运气不错第层目录0123456789ABCabc';
        for (const fam of families.slice(0, 3)) {
            try {
                await Promise.race([
                    document.fonts.load(`16px "${fam}"`, sampleText),
                    new Promise(r => setTimeout(r, 3200))
                ]);
            } catch {}
        }
    }

    return activeFamily;
}

export async function buildFontConfigForTargetAsync(target = 'html') {
    const isPdf = target === 'pdf';
    const fontMode = isPdf ? settings.pdfFontMode : settings.htmlFontMode;
    if (fontMode === 'tavern' || !isPdf) {
        await resolveHmThemeFonts();
    }
    if (!isPdf) {
        return buildFontConfigForTarget('html');
    }

    const baseConfig = buildFontConfigForTarget('pdf');
    let customFontBytes = null;

    if (fontMode === 'custom') {
        const uploaded = await readCustomPdfFontFile();
        if (uploaded && uploaded.bytes?.byteLength > 64) {
            customFontBytes = uploaded.bytes;
        } else if (settings.pdfCustomFontImport) {
            customFontBytes = await tryFetchDirectFontBytes(settings.pdfCustomFontImport);
        }
    } else if (fontMode === 'tavern') {
        const hmStored = await readHmFontFilesDb();
        if (hmStored) {
            if (hmStored?.setting?.type === 'upload') {
                customFontBytes = await extractBinaryFromHmStoredSlot(hmStored);
            } else if (hmStored?.setting?.type === 'network' && hmStored.setting.url) {
                customFontBytes = await tryFetchDirectFontBytes(hmStored.setting.url);
            }
        }
        // In PDF mode, preserve live HMFont_ runtime family at the front so canvas can render it directly!
        const targetEl = pickTavernFontElement();
        const rawLiveFF = targetEl ? (getComputedStyle(targetEl).fontFamily || '') : '';
        if (rawLiveFF && /HMFont_/i.test(rawLiveFF)) {
            baseConfig.bodyFontFamily = mergeFontFamilies(rawLiveFF, baseConfig.bodyFontFamily);
        }
    }

    const resolvedFamily = await ensurePdfFontLoadedInDom(
        baseConfig.bodyFontFamily,
        baseConfig.importedCss,
        customFontBytes
    );

    return {
        ...baseConfig,
        bodyFontFamily: resolvedFamily,
        uiFontFamily: '"PingFang SC", "Heiti SC", "STHeitiSC-Light", "Microsoft YaHei", "Noto Sans SC", sans-serif',
        customFontBytes,
        fontMode
    };
}

export async function buildHtmlFontConfigAsync() {
    return buildFontConfigForTargetAsync('html');
}

export async function buildPdfFontConfigAsync() {
    return buildFontConfigForTargetAsync('pdf');
}

export function appendFallbackOnlineFontImport(bodyFontFamily, importedCss) {
    const usesKingHwa = splitFontFamilyList(bodyFontFamily)
        .some(f => stripFontQuotes(f).toLowerCase() === 'kinghwaoldsong');
    if (!usesKingHwa) return importedCss;
    const existing = String(importedCss || '');
    if (/fontsapi\.zeoseven\.com\/309\/main\/result\.css/i.test(existing)) {
        return existing;
    }
    return existing
        ? `${DEFAULT_FALLBACK_FONT_IMPORT}\n${existing}`
        : DEFAULT_FALLBACK_FONT_IMPORT;
}

export function buildFontConfigForTarget(target = 'html') {
    const isPdf = target === 'pdf';
    const fontMode = isPdf ? settings.pdfFontMode : settings.htmlFontMode;
    const rawFallback = isPdf ? settings.pdfFallbackFont : settings.htmlFallbackFont;
    const rawCustomImport = isPdf ? settings.pdfCustomFontImport : settings.htmlCustomFontImport;
    const rawCustomFamily = isPdf ? settings.pdfCustomFontFamily : settings.htmlCustomFontFamily;

    const fallback = (rawFallback || '').trim() || DEFAULT_FALLBACK_FONT;

    if (isPdf && fontMode !== 'tavern' && fontMode !== 'custom') {
        const preset = PDF_FONT_PRESETS.find(p => p.id === fontMode);
        if (preset && preset.family) {
            const bodyFontFamily = mergeFontFamilies(preset.family, fallback);
            return {
                bodyFontFamily,
                importedCss: appendFallbackOnlineFontImport(bodyFontFamily, preset.importCss || '')
            };
        }
    }

    if (fontMode === 'custom') {
        const { css, extractedFamily } = normalizeCustomFontImport(rawCustomImport);
        const customFamily = (rawCustomFamily || '').trim() || extractedFamily;
        const bodyFontFamily = mergeFontFamilies(customFamily, fallback);
        return {
            bodyFontFamily,
            importedCss: appendFallbackOnlineFontImport(bodyFontFamily, css)
        };
    }
    const detected = detectTavernFontInfo();
    const bodyFontFamily = mergeFontFamilies(detected.computedFontFamily, fallback);
    return {
        bodyFontFamily,
        importedCss: appendFallbackOnlineFontImport(bodyFontFamily, detected.importedCss)
    };
}

export function buildHtmlFontConfig() {
    return buildFontConfigForTarget('html');
}
