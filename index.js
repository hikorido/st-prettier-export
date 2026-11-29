jQuery(async () => {
    const context = SillyTavern.getContext();

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function formatMarkdownText(text) {
        let html = escapeHtml(text);
        html = html.replace(/\*\*([\s\S]+?)\*\*/g, '<strong>$1</strong>');
        html = html.replace(/\*([^\*\n]+?)\*/g, '<em>$1</em>');
        return html.split(/\n{2,}/).map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
    }

    function parseMessage(rawText, options) {
        let text = rawText || '';
        const collapsedBlocks = [];

        text = text.replace(/<think>([\s\S]*?)<\/think>/gi, (_, content) => {
            if (options.keepThink) {
                collapsedBlocks.push({ title: '思考过程', content: escapeHtml(content.trim()) });
            }
            return '';
        });

        text = text.replace(/<(details|div|table|style)[\s\S]*?<\/\1>/gi, (match) => {
            if (options.keepHtmlBlocks) {
                collapsedBlocks.push({ title: '状态栏 / 附加面板', content: escapeHtml(match.trim()) });
            }
            return '';
        });

        return {
            cleanText: text.trim(),
            collapsedBlocks
        };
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

    function exportAsHtml(options) {
        const { chat, name1, name2 } = SillyTavern.getContext();
        const messages = chat.filter(m => !m.is_system);
        const dateStr = new Date().toISOString().slice(0, 10);

        const bodyHtml = messages.map(m => {
            const isUser = Boolean(m.is_user);
            const sender = escapeHtml(m.name || (isUser ? name1 : name2));
            const { cleanText, collapsedBlocks } = parseMessage(m.mes, options);

            const detailsHtml = collapsedBlocks.map(b =>
                `<details><summary>${b.title}</summary><pre>${b.content}</pre></details>`
            ).join('');

            return `
            <article class="msg ${isUser ? 'user' : 'char'}">
                <div class="role">${sender}</div>
                ${detailsHtml}
                <div class="content">${formatMarkdownText(cleanText)}</div>
            </article>`;
        }).join('\n');

        const fullHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(name2)} - 聊天存档</title>
<style>
:root { --bg: #ffffff; --text: #1a1a1a; --muted: #666666; --border: #e0e0e0; --user-bg: #f6f6f6; }
body.dark { --bg: #141414; --text: #e2e2e2; --muted: #888888; --border: #2e2e2e; --user-bg: #1e1e1e; }
body { margin: 0; background: var(--bg); color: var(--text); font-family: "KingHwaOldSong", "Noto Serif SC", "Songti SC", serif; line-height: 1.85; font-size: 17px; transition: background 0.2s, color 0.2s; }
.toolbar { position: fixed; top: 14px; right: 16px; display: flex; gap: 8px; z-index: 100; }
.toolbar button { background: var(--bg); color: var(--text); border: 1px solid var(--border); padding: 4px 10px; font-size: 12px; cursor: pointer; font-family: sans-serif; }
.container { max-width: 680px; margin: 0 auto; padding: 56px 20px 80px; }
header { border-bottom: 1px solid var(--text); padding-bottom: 16px; margin-bottom: 40px; }
header h1 { margin: 0 0 6px; font-size: 24px; font-weight: normal; }
.meta { font-size: 12px; color: var(--muted); font-family: sans-serif; }
.msg { margin-bottom: 34px; }
.role { font-size: 12px; letter-spacing: 0.08em; color: var(--muted); margin-bottom: 8px; font-family: sans-serif; font-weight: 600; }
.msg.user { background: var(--user-bg); padding: 16px 20px; border-left: 2px solid var(--text); }
.content p { margin: 0 0 1em; }
.content p:last-child { margin-bottom: 0; }
details { margin: 8px 0 12px; font-size: 13px; color: var(--muted); border: 1px solid var(--border); padding: 6px 10px; font-family: sans-serif; }
summary { cursor: pointer; user-select: none; }
details pre { white-space: pre-wrap; word-break: break-all; margin: 8px 0 0; font-size: 12px; }
body.hide-user .msg.user { display: none; }
@media (max-width: 600px) {
    body { font-size: 16px; line-height: 1.75; }
    .container { padding: 48px 16px 60px; }
}
</style>
</head>
<body>
<div class="toolbar">
    <button onclick="document.body.classList.toggle('hide-user')">仅看角色</button>
    <button onclick="document.body.classList.toggle('dark')">日/夜</button>
</div>
<div class="container">
    <header>
        <h1>${escapeHtml(name2)}</h1>
        <div class="meta">存档日期：${dateStr} · 共 ${messages.length} 条记录</div>
    </header>
    <main>${bodyHtml}</main>
</div>
</body>
</html>`;

        downloadFile(`${name2}_${dateStr}.html`, fullHtml, 'text/html;charset=utf-8');
    }

    function exportAsMarkdown() {
        const { chat, name1, name2 } = SillyTavern.getContext();
        const messages = chat.filter(m => !m.is_system);
        const dateStr = new Date().toISOString().slice(0, 10);

        const mdLines = [
            `# ${name2} - 聊天记录存档`,
            `> 存档日期：${dateStr} · 共 ${messages.length} 条记录`,
            ''
        ];

        messages.forEach(m => {
            const isUser = Boolean(m.is_user);
            const sender = m.name || (isUser ? name1 : name2);
            const { cleanText } = parseMessage(m.mes, { keepThink: false, keepHtmlBlocks: false });
            mdLines.push(`### **${sender}**\n\n${cleanText}\n\n---\n`);
        });

        downloadFile(`${name2}_${dateStr}.md`, mdLines.join('\n'), 'text/markdown;charset=utf-8');
    }

    function showExportDialog() {
        const { chat } = SillyTavern.getContext();
        if (!chat || chat.length === 0) {
            toastr.warning('当前没有可导出的聊天记录');
            return;
        }

        const html = `
        <div style="text-align: left; padding: 10px 4px;">
            <h3 style="margin-top: 0;">导出美化存档</h3>
            <label style="display: block; margin-bottom: 8px; cursor: pointer;">
                <input type="checkbox" id="pce_keep_think" checked> HTML 中折叠保留 &lt;think&gt; 思考过程
            </label>
            <label style="display: block; margin-bottom: 16px; cursor: pointer;">
                <input type="checkbox" id="pce_keep_html"> HTML 中折叠保留状态栏 / HTML 面板
            </label>
            <div style="display: flex; gap: 10px; justify-content: flex-end;">
                <button id="pce_btn_md" class="menu_button">导出 Markdown</button>
                <button id="pce_btn_html" class="menu_button">导出单文件 HTML</button>
            </div>
        </div>`;

        context.callGenericPopup(html, context.POPUP_TYPE.TEXT, '', { okButton: '关闭' });

        setTimeout(() => {
            $('#pce_btn_html').on('click', () => {
                exportAsHtml({
                    keepThink: $('#pce_keep_think').is(':checked'),
                    keepHtmlBlocks: $('#pce_keep_html').is(':checked')
                });
            });
            $('#pce_btn_md').on('click', () => {
                exportAsMarkdown();
            });
        }, 50);
    }

    const menuButton = `
    <div id="pretty_chat_export_btn" class="list-group-item flex-container flexGap5">
        <div class="fa-solid fa-book-open extensionsMenuExtensionButton"></div>
        <span>导出美化存档</span>
    </div>`;

    $('#extensionsMenu').append(menuButton);
    $('#pretty_chat_export_btn').on('click', showExportDialog);
});
