(function () {
    'use strict';

    const vscode = acquireVsCodeApi();

    let state = {
        ide: 'vscode',
        ideDisplayName: 'Visual Studio Code',
        providers: [],
        selectedProvider: '',
        githubSource: '',
        lastRefreshedAt: null,
        usingCache: false,
        agents: [],
        selectedAgentIds: new Set(),
        isLoading: false,
        errorMessage: null,
        skippedErrors: [],
        executionState: null // { agentId, status, message }
    };

    let toastTimer = null;

    const ideBadge = document.getElementById('ideBadge');
    const providerControl = document.getElementById('providerControl');
    const providerSelect = document.getElementById('providerSelect');
    const refreshProvidersBtn = document.getElementById('refreshProvidersBtn');
    const providerStatusBadge = document.getElementById('providerStatusBadge');
    const refreshBtn = document.getElementById('refreshBtn');
    const repoLinkBtn = document.getElementById('repoLinkBtn');
    const lastRefreshText = document.getElementById('lastRefreshText');
    const noticeBanner = document.getElementById('noticeBanner');
    const executionBanner = document.getElementById('executionBanner');
    const contentArea = document.getElementById('contentArea');
    const exportBtn = document.getElementById('exportBtn');
    const selectionHint = document.getElementById('selectionHint');
    const toast = document.getElementById('toast');

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatTimestamp(isoString) {
        if (!isoString) {
            return 'Not yet refreshed';
        }
        try {
            const d = new Date(isoString);
            if (Number.isNaN(d.getTime())) {
                return isoString;
            }
            return d.toLocaleString();
        } catch {
            return isoString;
        }
    }

    function showToast(message, variant) {
        if (toastTimer) {
            clearTimeout(toastTimer);
        }
        toast.textContent = message;
        toast.className = 'toast show ' + (variant || 'info');
        toastTimer = setTimeout(() => {
            toast.className = 'toast';
        }, 4500);
    }

    function renderHeaderMeta() {
        if (state.ideDisplayName) {
            ideBadge.textContent = state.ideDisplayName;
            ideBadge.hidden = false;
        } else {
            ideBadge.hidden = true;
        }

        // Only show VS Code provider dropdown when inside VS Code AND at least one provider is available.
        // Never display an empty dropdown. In Antigravity and Cursor, show detected IDE status instead.
        if (state.ide === 'vscode' && Array.isArray(state.providers) && state.providers.length > 0) {
            providerControl.hidden = false;
            providerStatusBadge.hidden = true;
            const currentOptions = state.providers.map(p => {
                const selectedAttr = p.id === state.selectedProvider ? ' selected' : '';
                const modeLabel = p.supportsAutoSubmit ? '' : ' (clipboard)';
                return `<option value="${escapeHtml(p.id)}"${selectedAttr}>${escapeHtml(p.label + modeLabel)}</option>`;
            }).join('');
            providerSelect.innerHTML = currentOptions;
            providerSelect.value = state.selectedProvider || state.providers[0].id;
        } else {
            providerControl.hidden = true;
            providerSelect.innerHTML = '';
            if (state.ide === 'vscode') {
                providerStatusBadge.textContent = 'No chat provider detected';
            } else {
                providerStatusBadge.textContent = `${state.ideDisplayName || state.ide} (clipboard handoff)`;
            }
            providerStatusBadge.hidden = false;
        }

        if (state.githubSource) {
            repoLinkBtn.textContent = state.githubSource;
        } else {
            repoLinkBtn.textContent = 'Using bundled local agents — click to connect a GitHub repo';
        }

        lastRefreshText.textContent = formatTimestamp(state.lastRefreshedAt);
        refreshBtn.disabled = state.isLoading;
    }

    function renderBanners() {
        if (state.errorMessage && state.usingCache) {
            noticeBanner.className = 'banner banner-warning';
            noticeBanner.innerHTML = `<strong>Showing cached agents:</strong> GitHub refresh failed (${escapeHtml(state.errorMessage)}). Your last successfully loaded agents remain available.`;
            noticeBanner.hidden = false;
        } else if (state.errorMessage) {
            noticeBanner.className = 'banner banner-error';
            noticeBanner.innerHTML = `<strong>Refresh failed:</strong> ${escapeHtml(state.errorMessage)}`;
            noticeBanner.hidden = false;
        } else if (Array.isArray(state.skippedErrors) && state.skippedErrors.length > 0) {
            noticeBanner.className = 'banner banner-warning';
            const items = state.skippedErrors.map(e => `<li>${escapeHtml(e)}</li>`).join('');
            noticeBanner.innerHTML = `<strong>Loaded with ${state.skippedErrors.length} warning(s):</strong><ul style="margin:6px 0 0 18px;padding:0;">${items}</ul>`;
            noticeBanner.hidden = false;
        } else {
            noticeBanner.hidden = true;
            noticeBanner.innerHTML = '';
        }

        if (state.executionState && state.executionState.message) {
            const status = state.executionState.status;
            const labelMap = {
                preparing: 'Preparing prompt',
                opening: 'Opening chat',
                submitted: 'Submitted successfully',
                copied: 'Prompt copied to clipboard',
                unavailable: 'Provider unavailable',
                failed: 'Execution failed'
            };
            const classMap = {
                preparing: 'banner-info',
                opening: 'banner-info',
                submitted: 'banner-success',
                copied: 'banner-warning',
                unavailable: 'banner-error',
                failed: 'banner-error'
            };
            const heading = labelMap[status] || status;
            executionBanner.className = 'banner ' + (classMap[status] || 'banner-info');
            executionBanner.innerHTML = `<strong>${escapeHtml(heading)}:</strong> ${escapeHtml(state.executionState.message)}`;
            executionBanner.hidden = false;
        } else {
            executionBanner.hidden = true;
            executionBanner.innerHTML = '';
        }
    }

    function renderFooter() {
        const count = state.selectedAgentIds.size;
        exportBtn.disabled = count === 0 || state.isLoading;
        if (count > 0) {
            exportBtn.textContent = `Export ${count} Selected to Workspace`;
            selectionHint.textContent = `${count} agent(s) selected for optional file export.`;
        } else {
            exportBtn.textContent = 'Export Files to Workspace';
            selectionHint.textContent = 'Click Play on any card to run its full prompt without writing workspace files.';
        }
    }

    function renderAgents() {
        if (state.isLoading && state.agents.length === 0) {
            contentArea.innerHTML = '<div class="state-box">Loading agents from GitHub...</div>';
            return;
        }

        if (state.agents.length === 0) {
            contentArea.innerHTML = `
                <div class="state-box">
                    <p><strong>No agents loaded yet.</strong></p>
                    <p>Click <strong>Refresh</strong> to connect a public GitHub repository containing <code>agents.json</code>.</p>
                </div>`;
            return;
        }

        const grouped = {};
        for (const agent of state.agents) {
            const cat = agent.category || 'General';
            if (!grouped[cat]) {
                grouped[cat] = [];
            }
            grouped[cat].push(agent);
        }

        let html = '';
        for (const [category, agents] of Object.entries(grouped)) {
            html += `<section class="category">
                <h2 class="category-title">${escapeHtml(category)}</h2>
                <div class="category-grid">`;

            for (const agent of agents) {
                const isSelected = state.selectedAgentIds.has(agent.id);
                const isExecuting = Boolean(
                    state.executionState &&
                    state.executionState.agentId === agent.id &&
                    (state.executionState.status === 'preparing' || state.executionState.status === 'opening')
                );

                const tags = Array.isArray(agent.tags) && agent.tags.length > 0
                    ? agent.tags
                    : (Array.isArray(agent.capabilities) ? agent.capabilities : []);

                const tagsHtml = tags.length > 0
                    ? `<div class="tag-list">${tags.map(t => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>`
                    : '';

                const versionBadge = agent.version
                    ? `<span class="version-badge">v${escapeHtml(agent.version)}</span>`
                    : '';

                const descHtml = agent.description
                    ? `<p class="agent-desc">${escapeHtml(agent.description)}</p>`
                    : '<p class="agent-desc">No description provided.</p>';

                const templateCount = Array.isArray(agent.supportingFiles) ? agent.supportingFiles.length : 0;
                const templateNote = templateCount > 0
                    ? `<span class="meta-pill">${templateCount} template${templateCount === 1 ? '' : 's'}</span>`
                    : '';

                const tooltipText = agent.tooltip || agent.description || `${agent.name} (v${agent.version || '1.0.0'})`;
                const playIconSvg = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 2.5v11l9-5.5L4 2.5z"/></svg>';

                html += `
                <article class="agent-card${isSelected ? ' selected' : ''}" data-card-id="${escapeHtml(agent.id)}" title="${escapeHtml(tooltipText)}">
                    <div class="card-header">
                        <div class="card-title-group">
                            <label class="card-check" title="Select for optional workspace file export">
                                <input type="checkbox" class="export-checkbox" data-agent-id="${escapeHtml(agent.id)}"${isSelected ? ' checked' : ''}>
                                <span class="agent-name">${escapeHtml(agent.name)}</span>
                            </label>
                            <button
                                type="button"
                                class="play-icon-btn${isExecuting ? ' running' : ''}"
                                data-play-id="${escapeHtml(agent.id)}"
                                title="${isExecuting ? 'Running Agent...' : 'Run Agent'}"
                                aria-label="Run Agent: ${escapeHtml(agent.name)}"
                                ${isExecuting ? 'disabled' : ''}
                            >${playIconSvg}</button>
                        </div>
                        ${versionBadge}
                    </div>
                    ${descHtml}
                    <div class="card-meta">
                        ${tagsHtml}
                        ${templateNote}
                    </div>
                </article>`;
            }

            html += '</div></section>';
        }

        contentArea.innerHTML = html;

        contentArea.querySelectorAll('.export-checkbox').forEach(cb => {
            cb.addEventListener('change', (e) => {
                const target = e.currentTarget;
                const agentId = target.dataset.agentId;
                if (target.checked) {
                    state.selectedAgentIds.add(agentId);
                } else {
                    state.selectedAgentIds.delete(agentId);
                }
                const card = target.closest('.agent-card');
                if (card) {
                    card.classList.toggle('selected', target.checked);
                }
                renderFooter();
            });
        });

        contentArea.querySelectorAll('.play-icon-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const agentId = e.currentTarget.dataset.playId;
                if (!agentId) {
                    return;
                }
                const providerId = state.ide === 'vscode' ? (state.selectedProvider || undefined) : undefined;
                state.executionState = {
                    agentId,
                    status: 'preparing',
                    message: 'Preparing complete agent prompt...'
                };
                renderBanners();
                renderAgents();
                vscode.postMessage({
                    type: 'playAgent',
                    agentId,
                    providerId
                });
            });
        });
    }

    function renderAll() {
        renderHeaderMeta();
        renderBanners();
        renderAgents();
        renderFooter();
    }

    window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || typeof msg.type !== 'string') {
            return;
        }

        switch (msg.type) {
            case 'initState':
                state.ide = msg.ide || 'vscode';
                state.ideDisplayName = msg.ideDisplayName || '';
                state.providers = Array.isArray(msg.providers) ? msg.providers : [];
                state.selectedProvider = msg.selectedProvider || (state.providers[0]?.id || '');
                state.githubSource = msg.githubSource || '';
                state.lastRefreshedAt = msg.lastRefreshedAt || null;
                state.agents = Array.isArray(msg.agents) ? msg.agents : [];
                state.usingCache = Boolean(msg.usingCache);
                state.isLoading = false;
                renderAll();
                break;

            case 'providersUpdated':
                state.ide = msg.ide || state.ide;
                state.ideDisplayName = msg.ideDisplayName || state.ideDisplayName;
                state.providers = Array.isArray(msg.providers) ? msg.providers : [];
                state.selectedProvider = msg.selectedProvider || (state.providers[0]?.id || '');
                renderHeaderMeta();
                break;

            case 'agentsLoading':
                state.isLoading = true;
                state.errorMessage = null;
                if (msg.githubSource) {
                    state.githubSource = msg.githubSource;
                }
                renderAll();
                break;

            case 'agentsLoaded':
                state.isLoading = false;
                state.errorMessage = null;
                state.usingCache = false;
                state.skippedErrors = Array.isArray(msg.skippedErrors) ? msg.skippedErrors : [];
                state.agents = Array.isArray(msg.agents) ? msg.agents : [];
                state.githubSource = msg.githubSource || state.githubSource;
                state.lastRefreshedAt = msg.lastRefreshedAt || new Date().toISOString();
                {
                    const validIds = new Set(state.agents.map(a => a.id));
                    for (const id of Array.from(state.selectedAgentIds)) {
                        if (!validIds.has(id)) {
                            state.selectedAgentIds.delete(id);
                        }
                    }
                }
                showToast(`Loaded ${state.agents.length} agent(s) from GitHub.`, 'success');
                renderAll();
                break;

            case 'agentsRefreshError':
                state.isLoading = false;
                state.errorMessage = msg.message || 'Unable to load agents from GitHub.';
                state.usingCache = Boolean(msg.usingCache);
                if (Array.isArray(msg.fallbackAgents)) {
                    state.agents = msg.fallbackAgents;
                }
                if (msg.githubSource) {
                    state.githubSource = msg.githubSource;
                }
                if (msg.lastRefreshedAt !== undefined) {
                    state.lastRefreshedAt = msg.lastRefreshedAt;
                }
                showToast(
                    state.usingCache ? 'GitHub unavailable — showing cached agents.' : 'GitHub refresh failed.',
                    state.usingCache ? 'warning' : 'error'
                );
                renderAll();
                break;

            case 'executionStatus':
                state.executionState = {
                    agentId: msg.agentId,
                    status: msg.status,
                    message: msg.message
                };
                renderBanners();
                renderAgents();
                if (msg.status === 'submitted') {
                    showToast('Prompt submitted successfully.', 'success');
                } else if (msg.status === 'copied') {
                    showToast('Prompt copied to clipboard — paste into chat.', 'warning');
                } else if (msg.status === 'failed' || msg.status === 'unavailable') {
                    showToast(msg.message, 'error');
                }
                break;

            case 'exportComplete':
                showToast(msg.message || 'Exported agent files to workspace.', 'success');
                break;

            case 'exportError':
                showToast(msg.message || 'Export failed.', 'error');
                break;
        }
    });

    providerSelect.addEventListener('change', (e) => {
        state.selectedProvider = e.target.value;
        vscode.postMessage({ type: 'selectProvider', providerId: state.selectedProvider });
    });

    if (refreshProvidersBtn) {
        refreshProvidersBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'refreshProviders' });
        });
    }

    refreshBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'refreshAgents' });
    });

    repoLinkBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'changeRepository' });
    });

    exportBtn.addEventListener('click', () => {
        if (state.selectedAgentIds.size === 0) {
            return;
        }
        vscode.postMessage({
            type: 'exportAgents',
            agentIds: Array.from(state.selectedAgentIds)
        });
    });

    // Signal readiness to extension host
    vscode.postMessage({ type: 'ready' });
})();
