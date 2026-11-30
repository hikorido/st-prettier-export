export function parseRgbString(str) {
    const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    return {
        r: Math.max(0, Math.min(255, Math.round(Number(m[1])))),
        g: Math.max(0, Math.min(255, Math.round(Number(m[2])))),
        b: Math.max(0, Math.min(255, Math.round(Number(m[3])))),
        a: m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])))
    };
}

export function resolveCssColorToRgba(expr) {
    if (!expr || !document.body) return null;
    const probe = document.createElement('span');
    probe.style.display = 'none';
    probe.style.backgroundColor = expr;
    document.body.appendChild(probe);
    const computed = getComputedStyle(probe).backgroundColor;
    document.body.removeChild(probe);
    return parseRgbString(computed);
}

export function blendRgbaOverRgb(fg, bg) {
    if (!fg) return bg;
    const a = Math.max(0, Math.min(1, fg.a ?? 1));
    return {
        r: Math.round(fg.r * a + bg.r * (1 - a)),
        g: Math.round(fg.g * a + bg.g * (1 - a)),
        b: Math.round(fg.b * a + bg.b * (1 - a)),
        a: 1
    };
}

export function mixRgb(c1, c2, weight1) {
    const w1 = Math.max(0, Math.min(1, weight1));
    const w2 = 1 - w1;
    return {
        r: Math.round(c1.r * w1 + c2.r * w2),
        g: Math.round(c1.g * w1 + c2.g * w2),
        b: Math.round(c1.b * w1 + c2.b * w2),
        a: 1
    };
}

export function rgbColorDistance(c1, c2) {
    return Math.hypot(c1.r - c2.r, c1.g - c2.g, c1.b - c2.b);
}

export function getRelativeLuminance(rgb) {
    const toLinear = c => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

export function getContrastRatio(c1, c2) {
    const l1 = getRelativeLuminance(c1);
    const l2 = getRelativeLuminance(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function rgbToHex(rgb) {
    return '#' + [rgb.r, rgb.g, rgb.b].map(v => v.toString(16).padStart(2, '0')).join('');
}


export function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function escapeAttr(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;');
}

export function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}


export function downloadFile(filename, content, mimeType) {
    const parts = Array.isArray(content) ? content : [content];
    const blob = new Blob(parts, { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.style.display = 'none';
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
        if (a.parentNode) {
            a.parentNode.removeChild(a);
        }
        URL.revokeObjectURL(url);
    }, 60000);
}
