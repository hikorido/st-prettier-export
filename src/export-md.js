import { settings, syncPresetConfigs } from './settings.js';
import { downloadFile } from './utils.js';
import { scanChatState, parseMessage } from './rules.js';
import { syncExportRangeWithChat, getExportLayers, buildRangeLabel } from './range.js';

export function exportAsMarkdown() {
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

