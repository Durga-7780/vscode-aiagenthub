"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentPanel = void 0;
const fs = __importStar(require("fs"));
const vscode = __importStar(require("vscode"));
const ConfigManager_1 = require("../core/config/ConfigManager");
const GitHubAgentService_1 = require("../services/GitHubAgentService");
const AgentExportService_1 = require("../services/AgentExportService");
const Logger_1 = require("../services/Logger");
class AgentPanel {
    _extensionUri;
    registry;
    ideDetection;
    agentService;
    cacheService;
    githubAgentService;
    exportService;
    onAgentsUpdated;
    storageService;
    static viewType = 'aiAgentHubDashboard';
    static currentPanel;
    _panel;
    _disposables = [];
    isRefreshing = false;
    constructor(panel, _extensionUri, registry, ideDetection, agentService, cacheService, githubAgentService = new GitHubAgentService_1.GitHubAgentService(), exportService = new AgentExportService_1.AgentExportService(), onAgentsUpdated, storageService) {
        this._extensionUri = _extensionUri;
        this.registry = registry;
        this.ideDetection = ideDetection;
        this.agentService = agentService;
        this.cacheService = cacheService;
        this.githubAgentService = githubAgentService;
        this.exportService = exportService;
        this.onAgentsUpdated = onAgentsUpdated;
        this.storageService = storageService;
        this._panel = panel;
        this._panel.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };
        this._panel.webview.html = this._getHtmlForWebview(this._panel.webview);
        this._panel.webview.onDidReceiveMessage(async (data) => {
            await this.handleWebviewMessage(data);
        }, null, this._disposables);
        // Refresh provider list when panel regains visibility (handles lazy provider activation)
        this._panel.onDidChangeViewState((e) => {
            if (e.webviewPanel.visible) {
                void this.pushProvidersUpdate();
            }
        }, null, this._disposables);
        // Refresh provider list live when extensions are installed/uninstalled/enabled/disabled
        if (typeof vscode.extensions?.onDidChange === 'function') {
            this._disposables.push(vscode.extensions.onDidChange(() => {
                Logger_1.Logger.info('AgentPanel', 'Extensions changed; refreshing provider list.');
                void this.pushProvidersUpdate();
            }));
        }
        this._panel.onDidDispose(() => {
            AgentPanel.currentPanel = undefined;
            while (this._disposables.length) {
                const d = this._disposables.pop();
                d?.dispose();
            }
        }, null, this._disposables);
    }
    static createOrShow(extensionUri, registry, ideDetection, agentService, cacheService, onAgentsUpdated, storageService) {
        const column = vscode.window.activeTextEditor
            ? vscode.window.activeTextEditor.viewColumn
            : undefined;
        if (AgentPanel.currentPanel) {
            AgentPanel.currentPanel._panel.reveal(column);
            void AgentPanel.currentPanel.pushInitialState();
            return AgentPanel.currentPanel;
        }
        const panel = vscode.window.createWebviewPanel(AgentPanel.viewType, 'AI Agent Hub', column || vscode.ViewColumn.One, {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: [extensionUri]
        });
        AgentPanel.currentPanel = new AgentPanel(panel, extensionUri, registry, ideDetection, agentService, cacheService, new GitHubAgentService_1.GitHubAgentService(), new AgentExportService_1.AgentExportService(), onAgentsUpdated, storageService);
        return AgentPanel.currentPanel;
    }
    static async refreshState() {
        if (AgentPanel.currentPanel) {
            await AgentPanel.currentPanel.pushInitialState();
        }
    }
    static async promptAndRefreshFromGitHub() {
        if (AgentPanel.currentPanel) {
            await AgentPanel.currentPanel.promptForGitHubRefresh();
        }
    }
    async handleWebviewMessage(data) {
        if (!data || typeof data.type !== 'string') {
            return;
        }
        switch (data.type) {
            case 'ready': {
                await this.pushInitialState();
                break;
            }
            case 'refreshProviders': {
                await this.pushProvidersUpdate();
                break;
            }
            case 'refreshAgents':
            case 'changeRepository': {
                await this.promptForGitHubRefresh();
                break;
            }
            case 'selectProvider': {
                const providerId = typeof data.providerId === 'string' ? data.providerId : '';
                if (providerId === 'copilot' || providerId === 'codex' || providerId === 'claude' || providerId === '') {
                    Logger_1.Logger.info('AgentPanel', `User selected provider: "${providerId}"`);
                    await ConfigManager_1.ConfigManager.setSelectedProvider(providerId);
                }
                break;
            }
            case 'playAgent': {
                const agentId = typeof data.agentId === 'string' ? data.agentId : '';
                const providerId = (data.providerId === 'copilot' || data.providerId === 'codex' || data.providerId === 'claude')
                    ? data.providerId
                    : undefined;
                if (!agentId) {
                    return;
                }
                Logger_1.Logger.info('AgentPanel', `Play clicked for agent="${agentId}", provider="${providerId || 'auto'}"`);
                const result = await this.agentService.playAgent(agentId, providerId, (status, message) => {
                    this.postMessage({
                        type: 'executionStatus',
                        agentId,
                        status,
                        message
                    });
                });
                this.postMessage({
                    type: 'executionStatus',
                    agentId,
                    status: result.status,
                    message: result.message
                });
                break;
            }
            case 'exportAgents': {
                const agentIds = Array.isArray(data.agentIds) ? data.agentIds : [];
                if (agentIds.length === 0) {
                    return;
                }
                const agentsToExport = agentIds
                    .map(id => this.registry.getById(id))
                    .filter((a) => Boolean(a));
                if (agentsToExport.length === 0) {
                    vscode.window.showWarningMessage('No matching agents found to export.');
                    return;
                }
                try {
                    const currentIde = this.ideDetection.detectCurrentIde();
                    const { exportedCount, targetDir } = await this.exportService.exportAgentsToWorkspace(agentsToExport, currentIde);
                    const msg = `Exported ${exportedCount} agent file(s) to ${targetDir}.`;
                    vscode.window.showInformationMessage(msg);
                    this.postMessage({ type: 'exportComplete', agentIds, message: msg });
                }
                catch (err) {
                    const msg = `Failed to export agents: ${err?.message || String(err)}`;
                    vscode.window.showErrorMessage(msg);
                    this.postMessage({ type: 'exportError', message: msg });
                }
                break;
            }
        }
    }
    async resolveProviderState() {
        const ide = this.ideDetection.detectCurrentIde();
        const ideDisplayName = this.ideDetection.getAdapter(ide)?.displayName || ide;
        if (ide !== 'vscode') {
            return { ide, ideDisplayName, providers: [], selectedProvider: '' };
        }
        const providers = await this.ideDetection.chatProviderService.detectProviders();
        const saved = ConfigManager_1.ConfigManager.selectedProvider;
        let selectedProvider = '';
        if (providers.length > 0) {
            if (saved && providers.some(p => p.id === saved)) {
                selectedProvider = saved;
            }
            else {
                selectedProvider = providers[0].id;
                if (saved !== selectedProvider) {
                    await ConfigManager_1.ConfigManager.setSelectedProvider(selectedProvider);
                }
            }
        }
        return { ide, ideDisplayName, providers, selectedProvider };
    }
    async pushProvidersUpdate() {
        const providerState = await this.resolveProviderState();
        this.postMessage({
            type: 'providersUpdated',
            ...providerState
        });
    }
    async pushInitialState() {
        const providerState = await this.resolveProviderState();
        const githubSource = ConfigManager_1.ConfigManager.githubSource || this.cacheService.getSourceUrl() || '';
        const lastRefreshedAt = this.cacheService.getLastRefreshedAt() || null;
        this.postMessage({
            type: 'initState',
            ...providerState,
            githubSource,
            lastRefreshedAt,
            agents: this.registry.getAll(),
            usingCache: false
        });
    }
    async promptForGitHubRefresh() {
        if (this.isRefreshing) {
            return;
        }
        const currentUrl = ConfigManager_1.ConfigManager.githubSource || this.cacheService.getSourceUrl() || '';
        const enteredUrl = await vscode.window.showInputBox({
            title: 'AI Agent Hub: GitHub Repository',
            prompt: 'Enter a public GitHub repository URL (supports agents.json manifest or agents/ directory).',
            placeHolder: 'https://github.com/owner/repository',
            value: currentUrl,
            ignoreFocusOut: true,
            validateInput: (value) => GitHubAgentService_1.GitHubAgentService.validateUrl(value)
        });
        if (enteredUrl === undefined) {
            return;
        }
        await this.refreshFromGitHubUrl(enteredUrl.trim());
    }
    async refreshFromGitHubUrl(url) {
        this.isRefreshing = true;
        this.postMessage({ type: 'agentsLoading', githubSource: url });
        Logger_1.Logger.info('AgentPanel', `Refreshing agents from GitHub URL: ${url}`);
        try {
            const result = await this.githubAgentService.fetchAgents(url);
            Logger_1.Logger.info('AgentPanel', `GitHub refresh resolved via ${result.resolvedMode} (${result.resolvedLocation}): ${result.agents.length} valid, ${result.skippedErrors.length} skipped`);
            if (result.agents.length === 0) {
                const reason = result.skippedErrors.length > 0
                    ? `All discovered agents failed validation: ${result.skippedErrors.join('; ')}`
                    : `No valid agents were found at ${result.resolvedLocation}.`;
                throw new Error(reason);
            }
            // Atomically sync downloaded files into `<EXTENSION_ROOT>/agents/` (never globalStorage fallback)
            if (this.storageService) {
                const syncResult = await this.storageService.syncFromFetchResult(result);
                Logger_1.Logger.info('AgentPanel', `Extension root agents synced: ${syncResult.writtenFiles} file(s) at ${syncResult.managedRoot} (removedStale=${syncResult.removedStaleFiles})`);
            }
            await ConfigManager_1.ConfigManager.setGithubSource(result.sourceUrl);
            const savedCache = await this.cacheService.save(result.agents, result.sourceUrl, {
                schemaVersion: result.schemaVersion,
                resolvedMode: result.resolvedMode,
                resolvedBranch: result.resolvedBranch,
                resolvedLocation: result.resolvedLocation,
                manifest: result.manifest
            });
            // Remove old agents from the registry ONLY after a successful refresh
            this.registry.replaceAll(result.agents);
            this.onAgentsUpdated?.();
            const modeLabel = result.resolvedMode === 'manifest'
                ? `central manifest${result.schemaVersion ? ` (v${result.schemaVersion})` : ''}`
                : (result.resolvedMode === 'legacy-manifest'
                    ? 'legacy manifest'
                    : `agents/ folder (${result.resolvedBranch || 'default branch'})`);
            if (result.skippedErrors.length > 0) {
                Logger_1.Logger.warn('AgentPanel', `Skipped invalid agents: ${result.skippedErrors.join(' | ')}`);
                vscode.window.showWarningMessage(`Loaded ${result.agents.length} agent(s) via ${modeLabel}; skipped ${result.skippedErrors.length} issue(s): ${result.skippedErrors[0]}`);
            }
            else {
                vscode.window.showInformationMessage(`AI Agent Hub: Loaded ${result.agents.length} agent(s) via ${modeLabel}.`);
            }
            this.postMessage({
                type: 'agentsLoaded',
                agents: result.agents,
                githubSource: result.sourceUrl,
                lastRefreshedAt: savedCache.lastRefreshedAt,
                usingCache: false,
                resolvedMode: result.resolvedMode,
                resolvedBranch: result.resolvedBranch,
                schemaVersion: result.schemaVersion,
                disabledCount: result.disabledCount,
                skippedErrors: result.skippedErrors
            });
        }
        catch (err) {
            const errorMsg = err?.message || String(err);
            Logger_1.Logger.error('AgentPanel', `GitHub refresh failed: ${errorMsg}`);
            const cached = this.cacheService.get();
            const fallbackAgents = (cached && cached.agents.length > 0)
                ? cached.agents
                : this.registry.getAll();
            const usingCache = Boolean(cached && cached.agents.length > 0);
            if (usingCache) {
                vscode.window.showWarningMessage(`GitHub refresh failed (${errorMsg}). Showing last cached agents.`);
            }
            else {
                vscode.window.showErrorMessage(`GitHub refresh failed: ${errorMsg}`);
            }
            this.postMessage({
                type: 'agentsRefreshError',
                message: errorMsg,
                fallbackAgents,
                usingCache,
                githubSource: ConfigManager_1.ConfigManager.githubSource || cached?.sourceUrl || url,
                lastRefreshedAt: cached?.lastRefreshedAt || null
            });
        }
        finally {
            this.isRefreshing = false;
        }
    }
    postMessage(message) {
        try {
            void this._panel.webview.postMessage(message);
        }
        catch {
            // Ignore postMessage errors if panel was disposed mid-flight
        }
    }
    _getHtmlForWebview(webview) {
        const indexHtmlPath = vscode.Uri.joinPath(this._extensionUri, 'src', 'ui', 'webview', 'index.html');
        const scriptPathOnDisk = vscode.Uri.joinPath(this._extensionUri, 'src', 'ui', 'webview', 'app.js');
        const stylePathOnDisk = vscode.Uri.joinPath(this._extensionUri, 'src', 'ui', 'webview', 'styles.css');
        const scriptUri = webview.asWebviewUri(scriptPathOnDisk);
        const styleUri = webview.asWebviewUri(stylePathOnDisk);
        const nonce = this.generateNonce();
        let html = fs.readFileSync(indexHtmlPath.fsPath, 'utf8');
        html = html.replace(/\{\{cspSource\}\}/g, webview.cspSource);
        html = html.replace(/\{\{nonce\}\}/g, nonce);
        html = html.replace(/\{\{scriptUri\}\}/g, scriptUri.toString());
        html = html.replace(/\{\{styleUri\}\}/g, styleUri.toString());
        return html;
    }
    generateNonce() {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        let result = '';
        for (let i = 0; i < 32; i++) {
            result += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return result;
    }
}
exports.AgentPanel = AgentPanel;
//# sourceMappingURL=AgentPanel.js.map