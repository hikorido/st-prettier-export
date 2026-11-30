import { settings } from './settings.js';
import { parseMessage, formatContentWithWidgets } from './rules.js';

export const exportRangeState = {
    chatKey: null,
    fromLayer: 0,
    toLayer: 0,
    selectedLayerNums: new Set(),
    lastClickedLayer: null,
    hasExplicitClear: false
};

export function getChatKey(ctx = SillyTavern.getContext()) {
    return `${ctx.characterId ?? ''}_${ctx.groupId ?? ''}_${ctx.chatId ?? ''}`;
}

export function fillContiguousRangeSet(layerInfo, fromLayer, toLayer) {
    const set = new Set();
    (layerInfo.layers || []).forEach(l => {
        if (l.layerNum >= fromLayer && l.layerNum <= toLayer) {
            set.add(l.layerNum);
        }
    });
    return set;
}

export function setContiguousLayerRange(layerInfo, fromLayer, toLayer) {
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

export function updateRangeBoundsFromSelection(layerInfo) {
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

export function syncExportRangeWithChat(layerInfo) {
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

export function getExportLayers(scanState) {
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

export function extractCleanPreviewString(rawMes, scanState) {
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

export function getLayerPreviewText(layer, scanState = null, maxLen = 44) {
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

export function getLayerSearchText(layer, scanState = null) {
    const body = (layer?.messages || [])
        .map(m => `${m.name || ''} ${extractCleanPreviewString(m?.mes, scanState)}`)
        .join('\n')
        .toLowerCase();
    return `${layer.label} #${layer.layerNum} ${body}`;
}

export function buildRangeLabel(selectedLayers) {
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

