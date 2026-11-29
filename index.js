jQuery(async () => {
    const EXT_NAME = new URL(import.meta.url).pathname.split('/').slice(-2, -1)[0] || 'st-prettier-export';
    const EXT_PATH = `third-party/${EXT_NAME}`;

    const DEFAULT_FALLBACK_FONT = '"KingHwaOldSong", "Noto Serif SC", "Songti SC", serif';
    const DEFAULT_FALLBACK_FONT_IMPORT = '@import url("https://fontsapi.zeoseven.com/309/main/result.css");';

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
        htmlCustomFontFamily: ''
    };

    const context = SillyTavern.getContext();
    if (!context.extensionSettings[EXT_NAME]) {
        context.extensionSettings[EXT_NAME] = structuredClone(defaultSettings);
    }
    const settings = Object.assign({}, defaultSettings, context.extensionSettings[EXT_NAME]);
    settings.tagActions = Object.assign({}, defaultSettings.tagActions, settings.tagActions || {});
    settings.ruleActions = Object.assign({}, settings.ruleActions || {});
    settings.presetConfigs = Object.assign({}, settings.presetConfigs || {});
    if (!['layer', 'number', 'line', 'none'].includes(settings.htmlLayerDividerMode)) {
        settings.htmlLayerDividerMode = settings.htmlShowLayerDivider === false ? 'none' : 'layer';
    }
    context.extensionSettings[EXT_NAME] = settings;

    function saveSettings() {
        context.saveSettingsDebounced();
    }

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

    function normalizeCustomFontImport(rawInput) {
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

    function detectTavernFontInfo() {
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

    async function resolveHmThemeFonts() {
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

    async function buildHtmlFontConfigAsync() {
        if (settings.htmlFontMode !== 'custom') {
            await resolveHmThemeFonts();
        }
        return buildHtmlFontConfig();
    }

    function appendFallbackOnlineFontImport(bodyFontFamily, importedCss) {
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

    function buildHtmlFontConfig() {
        const fallback = (settings.htmlFallbackFont || '').trim() || DEFAULT_FALLBACK_FONT;
        if (settings.htmlFontMode === 'custom') {
            const { css, extractedFamily } = normalizeCustomFontImport(settings.htmlCustomFontImport);
            const customFamily = (settings.htmlCustomFontFamily || '').trim() || extractedFamily;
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

    const HTML_THEME_PRESETS = [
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

    function normalizeHtmlThemeId(themeId) {
        return HTML_THEME_PRESETS.some(item => item.id === themeId) ? themeId : 'light';
    }

    function normalizeDotRailMinWidth(val) {
        const n = parseInt(val, 10);
        if (Number.isNaN(n)) return 900;
        return Math.max(480, Math.min(3840, n));
    }

    function parseRgbString(str) {
        const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
        if (!m) return null;
        return {
            r: Math.max(0, Math.min(255, Math.round(Number(m[1])))),
            g: Math.max(0, Math.min(255, Math.round(Number(m[2])))),
            b: Math.max(0, Math.min(255, Math.round(Number(m[3])))),
            a: m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])))
        };
    }

    function resolveCssColorToRgba(expr) {
        if (!expr || !document.body) return null;
        const probe = document.createElement('span');
        probe.style.display = 'none';
        probe.style.backgroundColor = expr;
        document.body.appendChild(probe);
        const computed = getComputedStyle(probe).backgroundColor;
        document.body.removeChild(probe);
        return parseRgbString(computed);
    }

    function blendRgbaOverRgb(fg, bg) {
        if (!fg) return bg;
        const a = Math.max(0, Math.min(1, fg.a ?? 1));
        return {
            r: Math.round(fg.r * a + bg.r * (1 - a)),
            g: Math.round(fg.g * a + bg.g * (1 - a)),
            b: Math.round(fg.b * a + bg.b * (1 - a)),
            a: 1
        };
    }

    function mixRgb(c1, c2, weight1) {
        const w1 = Math.max(0, Math.min(1, weight1));
        const w2 = 1 - w1;
        return {
            r: Math.round(c1.r * w1 + c2.r * w2),
            g: Math.round(c1.g * w1 + c2.g * w2),
            b: Math.round(c1.b * w1 + c2.b * w2),
            a: 1
        };
    }

    function rgbColorDistance(c1, c2) {
        return Math.hypot(c1.r - c2.r, c1.g - c2.g, c1.b - c2.b);
    }

    function getRelativeLuminance(rgb) {
        const toLinear = c => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
    }

    function getContrastRatio(c1, c2) {
        const l1 = getRelativeLuminance(c1);
        const l2 = getRelativeLuminance(c2);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }

    function rgbToHex(rgb) {
        return '#' + [rgb.r, rgb.g, rgb.b].map(v => v.toString(16).padStart(2, '0')).join('');
    }

    function detectTavernThemeColors() {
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

    function buildHtmlThemeCssRule(selector, vars) {
        return `${selector} { --bg: ${vars.bg}; --text: ${vars.text}; --muted: ${vars.muted}; --border: ${vars.border}; --user-bg: ${vars.userBg}; --accent: ${vars.accent}; --quote: ${vars.quote || vars.accent}; --em: ${vars.em}; --drawer-bg: ${vars.drawerBg}; }`;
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
            html = html.replace(/“([^“”\n]+)”/g, '<span class="quote">“$1”</span>');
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
        toLayer: 0,
        selectedLayerNums: new Set(),
        lastClickedLayer: null,
        hasExplicitClear: false
    };

    function getChatKey(ctx = SillyTavern.getContext()) {
        return `${ctx.characterId ?? ''}_${ctx.groupId ?? ''}_${ctx.chatId ?? ''}`;
    }

    function fillContiguousRangeSet(layerInfo, fromLayer, toLayer) {
        const set = new Set();
        (layerInfo.layers || []).forEach(l => {
            if (l.layerNum >= fromLayer && l.layerNum <= toLayer) {
                set.add(l.layerNum);
            }
        });
        return set;
    }

    function setContiguousLayerRange(layerInfo, fromLayer, toLayer) {
        const { minLayer, maxLayer } = layerInfo;
        const clampedFrom = Math.max(minLayer, Math.min(maxLayer, fromLayer));
        const clampedTo = Math.max(clampedFrom, Math.min(maxLayer, toLayer));
        exportRangeState.chatKey = getChatKey();
        exportRangeState.fromLayer = clampedFrom;
        exportRangeState.toLayer = clampedTo;
        exportRangeState.selectedLayerNums = fillContiguousRangeSet(layerInfo, clampedFrom, clampedTo);
        exportRangeState.hasExplicitClear = exportRangeState.selectedLayerNums.size === 0;
        exportRangeState.lastClickedLayer = null;
    }

    function updateRangeBoundsFromSelection(layerInfo) {
        const validNums = (layerInfo.layers || [])
            .map(l => l.layerNum)
            .filter(n => exportRangeState.selectedLayerNums.has(n))
            .sort((a, b) => a - b);
        if (validNums.length > 0) {
            exportRangeState.fromLayer = validNums[0];
            exportRangeState.toLayer = validNums[validNums.length - 1];
            exportRangeState.hasExplicitClear = false;
        } else {
            exportRangeState.fromLayer = layerInfo.minLayer;
            exportRangeState.toLayer = layerInfo.maxLayer;
            exportRangeState.hasExplicitClear = true;
        }
    }

    function syncExportRangeWithChat(layerInfo) {
        const key = getChatKey();
        const { minLayer, maxLayer, layers } = layerInfo;
        const validSet = new Set((layers || []).map(l => l.layerNum));

        if (exportRangeState.chatKey !== key) {
            exportRangeState.chatKey = key;
            exportRangeState.fromLayer = minLayer;
            exportRangeState.toLayer = maxLayer;
            exportRangeState.selectedLayerNums = new Set(validSet);
            exportRangeState.lastClickedLayer = null;
            exportRangeState.hasExplicitClear = false;
        } else {
            const pruned = new Set();
            exportRangeState.selectedLayerNums.forEach(n => {
                if (validSet.has(n)) pruned.add(n);
            });
            exportRangeState.selectedLayerNums = pruned;

            if (pruned.size === 0 && !exportRangeState.hasExplicitClear && validSet.size > 0) {
                exportRangeState.selectedLayerNums = new Set(validSet);
            }
            updateRangeBoundsFromSelection(layerInfo);
        }
        return {
            ...exportRangeState,
            selectedLayerNums: new Set(exportRangeState.selectedLayerNums)
        };
    }

    function getExportLayers(scanState) {
        const { layerInfo } = scanState;
        const { fromLayer, toLayer, selectedLayerNums } = syncExportRangeWithChat(layerInfo);
        const includeUser = settings.exportIncludeUser !== false;
        const selectedLayers = layerInfo.layers
            .filter(l => selectedLayerNums.has(l.layerNum))
            .map(l => ({
                ...l,
                messages: includeUser ? l.messages : l.messages.filter(m => !m.is_user)
            }))
            .filter(l => l.messages.length > 0);
        return { selectedLayers, fromLayer, toLayer, includeUser };
    }

    function extractCleanPreviewString(rawMes, scanState) {
        const text = String(rawMes || '');
        if (!text.trim()) return '';
        const { cleanText } = scanState ? parseMessage(text, true, scanState) : { cleanText: text };
        return String(cleanText || '')
            .replace(/__PCE_WIDGET_\d+__/g, ' ')
            .replace(/<!--[\s\S]*?-->/g, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/[*_~`#>]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function getLayerPreviewText(layer, scanState = null, maxLen = 44) {
        const msgs = layer?.messages || [];
        if (!msgs.length) return '(空)';
        const ordered = [
            ...msgs.filter(m => !m.is_user),
            ...msgs.filter(m => m.is_user)
        ];
        for (const m of ordered) {
            const cleaned = extractCleanPreviewString(m?.mes, scanState);
            if (cleaned) {
                return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
            }
        }
        return '(仅折叠/美化组件)';
    }

    function getLayerSearchText(layer, scanState = null) {
        const body = (layer?.messages || [])
            .map(m => `${m.name || ''} ${extractCleanPreviewString(m?.mes, scanState)}`)
            .join('\n')
            .toLowerCase();
        return `${layer.label} #${layer.layerNum} ${body}`;
    }

    function buildRangeLabel(selectedLayers) {
        if (!selectedLayers.length) return '0 层';
        const first = selectedLayers[0];
        const last = selectedLayers[selectedLayers.length - 1];
        if (first.isOpening && selectedLayers.length === 1) return '开场白';

        // Check if selectedLayers is contiguous by layerNum
        const nums = selectedLayers.map(l => l.layerNum);
        const segments = [];
        let segStart = nums[0];
        let segEnd = nums[0];
        for (let i = 1; i < nums.length; i++) {
            if (nums[i] === segEnd + 1) {
                segEnd = nums[i];
            } else {
                segments.push([segStart, segEnd]);
                segStart = nums[i];
                segEnd = nums[i];
            }
        }
        segments.push([segStart, segEnd]);

        const fmtNum = n => (n === 0 ? '开场白' : `第 ${n} 层`);
        if (segments.length === 1) {
            const [s, e] = segments[0];
            return s === e ? fmtNum(s) : `${fmtNum(s)} – ${fmtNum(e)}`;
        }
        if (segments.length <= 3) {
            const segText = segments.map(([s, e]) => (s === e ? (s === 0 ? '开场白' : `${s}`) : `${s === 0 ? '开场白' : s}–${e}`)).join(', ');
            return `第 ${segText} 层 (共 ${nums.length} 层)`;
        }
        return `${fmtNum(first.layerNum)} – ${fmtNum(last.layerNum)} (已选 ${nums.length} 层)`;
    }

    function resolveAvatarUrlForMessage(m, ctx) {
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

    async function fetchAvatarDataUrl(url, cache) {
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

    async function exportAsHtml() {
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
                const joinedPreview = previewSnippets.join(' ').trim();
                const turnPreview = joinedPreview
                    ? (joinedPreview.length > 90 ? joinedPreview.slice(0, 90) + '…' : joinedPreview)
                    : '[折叠 / 美化内容]';
                renderedTurns.push({
                    layerNum: layer.layerNum,
                    isOpening: layer.isOpening,
                    label: turnLabel,
                    preview: turnPreview,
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
                    `<a class="toc-dot" href="#layer-${t.layerNum}" data-layer="${t.layerNum}" data-title="${escapeAttr(t.label)}" data-preview="${escapeAttr(t.preview)}" data-meta="${idx + 1} / ${renderedTurns.length}" aria-label="${escapeAttr(t.label)}"></a>`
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
    <div class="toc-rail-pop-preview"></div>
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
const tocPopPreviewEl = tocPopoverEl ? tocPopoverEl.querySelector('.toc-rail-pop-preview') : null;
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

        const bodyHtml = renderedTurns.map(t => t.html).join('\n');
        const rangeText = buildRangeLabel(selectedLayers);

        const fullHtml = `<!DOCTYPE html>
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
.layer-nav { position: fixed; right: 16px; bottom: 20px; z-index: 120; display: flex; flex-direction: column; gap: 6px; }
.layer-nav-btn { width: 36px; height: 36px; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 50%; display: flex; align-items: center; justify-content: center; padding: 0; cursor: pointer; opacity: 0.85; transition: opacity 0.15s, background 0.15s, border-color 0.15s; }
.layer-nav-btn:hover:not(:disabled) { opacity: 1; background: var(--user-bg); border-color: var(--accent, var(--text)); }
.layer-nav-btn:disabled { opacity: 0.3; cursor: default; }
.layer-nav-btn svg { width: 15px; height: 15px; stroke: currentColor; stroke-width: 2; fill: none; stroke-linecap: round; stroke-linejoin: round; }
@media (max-width: 600px) {
    body { font-size: 16px; line-height: 1.75; }
    .container { padding: 48px 16px 60px; }
    .layer-nav { right: 12px; bottom: 16px; }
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
    <button type="button" class="layer-nav-btn" id="pce-nav-prev" aria-label="上一层" title="上一层"><svg viewBox="0 0 24 24"><polyline points="18 15 12 9 6 15"></polyline></svg></button>
    <button type="button" class="layer-nav-btn" id="pce-nav-next" aria-label="下一层" title="下一层"><svg viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg></button>
</div>
<div class="container">
    <header>
        <h1>${escapeHtml(name2)}</h1>
        <div class="meta">存档日期：${dateStr} · ${escapeHtml(rangeText)} · 共 ${exportedMsgCount} 条记录</div>
    </header>
    <main>${bodyHtml}</main>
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
        const { tags, displayScripts, ignoredScripts, presetCfg, layerInfo } = scanState;
        const { name: activePresetName } = getActivePresetInfo();
        saveSettings();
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
            const ghRes = await fetch(`https://raw.githubusercontent.com/hikorido/st-prettier-export/main/manifest.json?t=${Date.now()}`);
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

    function ensurePanelStyles() {
        if ($('#pce-ui-styles').length) return;
        const styleHtml = `
        <style id="pce-ui-styles">
            .pce-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--SmartThemeBorderColor); margin-bottom: 10px; }
            .pce-tab-btn { flex: 1; background: transparent; border: none; border-bottom: 2px solid transparent; padding: 6px 10px; font-size:15px; font-weight: 600; color: var(--SmartThemeBodyColor); opacity: 0.65; cursor: pointer; transition: opacity 0.15s, border-color 0.15s; }
            .pce-tab-btn:hover { opacity: 0.9; }
            .pce-tab-btn.active { opacity: 1; border-bottom-color: var(--SmartThemeQuoteColor, #4a9eff); }
            .pce-tab-panel { display: none; }
            .pce-tab-panel.active { display: block; }
            .pce-setting-card { margin-bottom: 10px; padding: 9px 10px; border: 1px solid var(--SmartThemeBorderColor); border-radius: 6px; }
            .pce-setting-title { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-weight: bold; font-size:15px; }
            .pce-setting-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; font-size:15px; }
            .pce-setting-row:last-child { margin-bottom: 0; }
            .pce-font-detect-box { margin: 6px 0 8px; padding: 6px 8px; border-radius: 4px; border: 1px dashed var(--SmartThemeBorderColor); font-size:14px; line-height: 1.5; }
            .pce-field-label { display: block; font-size:14px; opacity: 0.85; margin-bottom: 4px; }
            .pce-quick-btns { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
            .pce-quick-btns .menu_button { padding: 3px 10px; font-size:13.5px; width: auto !important; flex: 0 0 auto; white-space: nowrap; }
            .pce-layer-picker { margin-top: 8px; border: 1px solid var(--SmartThemeBorderColor); border-radius: 5px; background: rgba(0, 0, 0, 0.12); }
            .pce-layer-picker > summary { cursor: pointer; padding: 6px 9px; font-size:14px; display: flex; align-items: center; justify-content: space-between; user-select: none; list-style: none; }
            .pce-layer-picker > summary::-webkit-details-marker { display: none; }
            .pce-layer-picker-body { padding: 7px 8px; border-top: 1px solid var(--SmartThemeBorderColor); display: flex; flex-direction: column; gap: 6px; }
            .pce-layer-toolbar { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
            .pce-layer-toolbar .menu_button { padding: 3px 9px; font-size:13.5px; width: auto !important; flex: 0 0 auto; white-space: nowrap; }
            .pce-layer-list { max-height: 200px; overflow-y: auto; border: 1px solid var(--SmartThemeBorderColor); border-radius: 4px; padding: 3px; display: flex; flex-direction: column; gap: 2px; }
            .pce-layer-row { display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 4px; cursor: pointer; font-size:14px; user-select: none; }
            .pce-layer-row:hover { background: rgba(255, 255, 255, 0.06); }
            .pce-layer-row.is-selected { background: rgba(74, 158, 255, 0.12); }
            .pce-layer-cb { margin: 0; cursor: pointer; flex-shrink: 0; }
            .pce-layer-badge { font-size:13px; font-weight: 600; padding: 1px 5px; border-radius: 3px; background: rgba(74, 158, 255, 0.18); flex-shrink: 0; }
            .pce-layer-badge.is-opening { background: rgba(16, 185, 129, 0.2); }
            .pce-layer-preview { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0.85; }
            .pce-footer-range { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size:14px; opacity: 0.85; margin-top: 8px; padding: 4px 2px; }
            .pce-link-btn { background: none; border: none; color: var(--SmartThemeQuoteColor, #4a9eff); cursor: pointer; padding: 0; font-size:14px; text-decoration: underline; }
            .pce-swatch-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 4px; }
            .pce-swatch-chip { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; opacity: 0.92; }
            .pce-swatch-dot { display: inline-block; width: 13px; height: 13px; border-radius: 3px; border: 1px solid rgba(128,128,128,0.45); flex-shrink: 0; }
        </style>`;
        $('head').append(styleHtml);
    }

    function refreshTavernFontUI(prefix) {
        const $info = $(`#${prefix}_tavern_font_info`);
        if (!$info.length) return;
        const render = () => {
            const info = detectTavernFontInfo();
            $info.html(
                `<div>检测到当前酒馆字体：<b>${escapeHtml(info.primaryFont)}</b></div>` +
                `<div style="opacity:0.78;">来源：${escapeHtml(info.sourceLabel)}</div>`
            );
        };
        render();
        resolveHmThemeFonts().then(overlay => {
            if (overlay && $(`#${prefix}_tavern_font_info`).length) {
                render();
            }
        }).catch(() => {});
    }

    function refreshThemePreviewUI(prefix) {
        const $box = $(`#${prefix}_theme_preview_box`);
        if (!$box.length) return;
        const themeId = normalizeHtmlThemeId(settings.htmlDefaultTheme);
        const preset = HTML_THEME_PRESETS.find(t => t.id === themeId);
        let vars;
        let headerHtml = '';

        if (themeId === 'tavern') {
            const detected = detectTavernThemeColors();
            vars = detected.vars;
            headerHtml = `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                    <span>已读取当前酒馆配色（<b>${detected.isDark ? '深色系' : '浅色系'}</b>）</span>
                    <button type="button" id="${prefix}_redetect_theme" class="menu_button" style="padding:2px 6px;font-size:13px;white-space:nowrap;">重新检测</button>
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
            const other = prefix === 'pce_panel' ? 'pce_popup' : 'pce_panel';
            $(`#${prefix}_redetect_theme`).on('click', () => {
                refreshThemePreviewUI(prefix);
                refreshThemePreviewUI(other);
            });
        }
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
                <div class="pce-setting-title">
                    <span>HTML 美化选项</span>
                </div>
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

    function showExportDialog() {
        ensurePanelStyles();
        const html = `
        <div style="text-align:left;padding:6px;">
            <h3 style="margin-top:0;margin-bottom:8px;">导出美化存档</h3>
            ${buildFilterControlsHtml('pce_popup', { isPanel: false })}
            <div class="pce-footer-range">
                <span>导出范围：<strong id="pce_popup_footer_range_info">全部</strong></span>
                <button type="button" id="pce_popup_jump_range" class="pce-link-btn">调整范围</button>
            </div>
            <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:6px;">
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
        ensurePanelStyles();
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
                    <div style="display:flex;gap:8px;margin-top:6px;">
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

    mountExtensionSettingsPanel();
    updateWandVisibility();
});
