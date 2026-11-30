import { EXT_NAME, EXT_PATH } from './settings.js';
import { escapeAttr } from './utils.js';

let resolvedExtTarget = { extensionName: EXT_PATH, global: false };

export async function checkRemoteVersion() {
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

export async function triggerExtensionUpdate() {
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

