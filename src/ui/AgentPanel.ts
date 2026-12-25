import * as fs from 'fs';
import * as vscode from 'vscode';
import { AgentRegistry } from '../core/agent/AgentRegistry';
import { ConfigManager } from '../core/config/ConfigManager';
import { IdeDetectionService } from '../services/IdeDetectionService';
import { AgentService } from '../services/AgentService';
import { GitHubAgentService } from '../services/GitHubAgentService';
import { AgentCacheService } from '../services/AgentCacheService';
import { AgentExportService } from '../services/AgentExportService';
import { AgentStorageService } from '../services/AgentStorageService';
import { Logger } from '../services/Logger';
import { AgentDefinition, ChatProviderId, ChatProviderInfo, ExecutionStatus } from '../core/agent/AgentDefinition';

export class AgentPanel {
    public static readonly viewType = 'aiAgentHubDashboard';
    private static currentPanel: AgentPanel | undefined;
    private readonly _panel: vscode.WebviewPanel;
    private readonly _disposables: vscode.Disposable[] = [];
    private isRefreshing = false;

    private constructor(
        panel: vscode.WebviewPanel,
        private readonly _extensionUri: vscode.Uri,
        private readonly registry: AgentRegistry,
        private readonly ideDetection: IdeDetectionService,
        private readonly agentService: AgentService,
        private readonly cacheService: AgentCacheService,
        private readonly githubAgentService: GitHubAgentService = new GitHubAgentService(),
        private readonly exportService: AgentExportService = new AgentExportService(),
        private readonly onAgentsUpdated?: () => void,
        private readonly storageService?: AgentStorageService
    ) {
        this._panel = panel;

        this._panel.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };

        this._panel.webview.html = this._getHtmlForWebview(this._panel.webview);

        this._panel.webview.onDidReceiveMessage(
            async (data: any) => {
                await this.handleWebviewMessage(data);
            },
            null,
            this._disposables
        );

        // Refresh provider list when panel regains visibility (handles lazy provider activation)
        this._panel.onDidChangeViewState(
            (e) => {
                if (e.webviewPanel.visible) {
                    void this.pushProvidersUpdate();
                }
            },
            null,
            this._disposables
        );

        // Refresh provider list live when extensions are installed/uninstalled/enabled/disabled
        if (typeof vscode.extensions?.onDidChange === 'function') {
            this._disposables.push(
                vscode.extensions.onDidChange(() => {
                    Logger.info('AgentPanel', 'Extensions changed; refreshing provider list.');
                    void this.pushProvidersUpdate();
                })
            );
        }

        this._panel.onDidDispose(
            () => {
                AgentPanel.currentPanel = undefined;
                while (this._disposables.length) {
                    const d = this._disposables.pop();
                    d?.dispose();
                }
            },
            null,
            this._disposables
        );
    }

    public static createOrShow(
        extensionUri: vscode.Uri,
        registry: AgentRegistry,
        ideDetection: IdeDetectionService,
        agentService: AgentService,
        cacheService: AgentCacheService,
        onAgentsUpdated?: () => void,
        storageService?: AgentStorageService
    ): AgentPanel {
        const column = vscode.window.activeTextEditor
            ? vscode.window.activeTextEditor.viewColumn
            : undefined;

        if (AgentPanel.currentPanel) {
            AgentPanel.currentPanel._panel.reveal(column);
            void AgentPanel.currentPanel.pushInitialState();
            return AgentPanel.currentPanel;
        }

        const panel = vscode.window.createWebviewPanel(
            AgentPanel.viewType,
            'AI Agent Hub',
            column || vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [extensionUri]
            }
        );

        AgentPanel.currentPanel = new AgentPanel(
            panel,
            extensionUri,
            registry,
            ideDetection,
            agentService,
            cacheService,
            new GitHubAgentService(),
            new AgentExportService(),
            onAgentsUpdated,
            storageService
        );
        return AgentPanel.currentPanel;
    }

    public static async refreshState(): Promise<void> {
        if (AgentPanel.currentPanel) {
            await AgentPanel.currentPanel.pushInitialState();
        }
    }

    public static async promptAndRefreshFromGitHub(): Promise<void> {
        if (AgentPanel.currentPanel) {
            await AgentPanel.currentPanel.promptForGitHubRefresh();
        }
    }

    private async handleWebviewMessage(data: any): Promise<void> {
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
                    Logger.info('AgentPanel', `User selected provider: "${providerId}"`);
                    await ConfigManager.setSelectedProvider(providerId as ChatProviderId | '');
                }
                break;
            }
            case 'playAgent': {
                const agentId = typeof data.agentId === 'string' ? data.agentId : '';
                const providerId = (data.providerId === 'copilot' || data.providerId === 'codex' || data.providerId === 'claude')
                    ? (data.providerId as ChatProviderId)
                    : undefined;

                if (!agentId) {
                    return;
                }

                Logger.info('AgentPanel', `Play clicked for agent="${agentId}", provider="${providerId || 'auto'}"`);
                const result = await this.agentService.playAgent(
                    agentId,
                    providerId,
                    (status: ExecutionStatus, message: string) => {
                        this.postMessage({
                            type: 'executionStatus',
                            agentId,
                            status,
                            message
                        });
                    }
                );

                this.postMessage({
                    type: 'executionStatus',
                    agentId,
                    status: result.status,
                    message: result.message
                });
                break;
            }
            case 'exportAgents': {
                const agentIds: string[] = Array.isArray(data.agentIds) ? data.agentIds : [];
                if (agentIds.length === 0) {
                    return;
                }
                const agentsToExport = agentIds
                    .map(id => this.registry.getById(id))
                    .filter((a): a is AgentDefinition => Boolean(a));

                if (agentsToExport.length === 0) {
                    vscode.window.showWarningMessage('No matching agents found to export.');
                    return;
                }

                try {
                    const currentIde = this.ideDetection.detectCurrentIde();
                    const { exportedCount, targetDir } = await this.exportService.exportAgentsToWorkspace(
                        agentsToExport,
                        currentIde
                    );
                    const msg = `Exported ${exportedCount} agent file(s) to ${targetDir}.`;
                    vscode.window.showInformationMessage(msg);
                    this.postMessage({ type: 'exportComplete', agentIds, message: msg });
                } catch (err: any) {
                    const msg = `Failed to export agents: ${err?.message || String(err)}`;
                    vscode.window.showErrorMessage(msg);
                    this.postMessage({ type: 'exportError', message: msg });
                }
                break;
            }
        }
    }

    private async resolveProviderState(): Promise<{
        ide: string;
        ideDisplayName: string;
        providers: ChatProviderInfo[];
        selectedProvider: string;
    }> {
        const ide = this.ideDetection.detectCurrentIde();
        const ideDisplayName = this.ideDetection.getAdapter(ide)?.displayName || ide;

        if (ide !== 'vscode') {
            return { ide, ideDisplayName, providers: [], selectedProvider: '' };
        }

        const providers = await this.ideDetection.chatProviderService.detectProviders();
        const saved = ConfigManager.selectedProvider;
        let selectedProvider = '';

        if (providers.length > 0) {
            if (saved && providers.some(p => p.id === saved)) {
                selectedProvider = saved;
            } else {
                selectedProvider = providers[0].id;
                if (saved !== selectedProvider) {
                    await ConfigManager.setSelectedProvider(selectedProvider as ChatProviderId);
                }
            }
        }

        return { ide, ideDisplayName, providers, selectedProvider };
    }

    private async pushProvidersUpdate(): Promise<void> {
        const providerState = await this.resolveProviderState();
        this.postMessage({
            type: 'providersUpdated',
            ...providerState
        });
    }

    private async pushInitialState(): Promise<void> {
        const providerState = await this.resolveProviderState();
        const githubSource = ConfigManager.githubSource || this.cacheService.getSourceUrl() || '';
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

    public async promptForGitHubRefresh(): Promise<void> {
        if (this.isRefreshing) {
            return;
        }

        const currentUrl = ConfigManager.githubSource || this.cacheService.getSourceUrl() || '';
        const enteredUrl = await vscode.window.showInputBox({
            title: 'AI Agent Hub: GitHub Repository',
            prompt: 'Enter a public GitHub repository URL (supports agents.json manifest or agents/ directory).',
            placeHolder: 'https://github.com/owner/repository',
            value: currentUrl,
            ignoreFocusOut: true,
            validateInput: (value) => GitHubAgentService.validateUrl(value)
        });

        if (enteredUrl === undefined) {
            return;
        }

        await this.refreshFromGitHubUrl(enteredUrl.trim());
    }

    public async refreshFromGitHubUrl(url: string): Promise<void> {
        this.isRefreshing = true;
        this.postMessage({ type: 'agentsLoading', githubSource: url });
        Logger.info('AgentPanel', `Refreshing agents from GitHub URL: ${url}`);

        try {
            const result = await this.githubAgentService.fetchAgents(url);
            Logger.info(
                'AgentPanel',
                `GitHub refresh resolved via ${result.resolvedMode} (${result.resolvedLocation}): ${result.agents.length} valid, ${result.skippedErrors.length} skipped`
            );

            if (result.agents.length === 0) {
                const reason = result.skippedErrors.length > 0
                    ? `All discovered agents failed validation: ${result.skippedErrors.join('; ')}`
                    : `No valid agents were found at ${result.resolvedLocation}.`;
                throw new Error(reason);
            }

            // Atomically sync downloaded files into `<EXTENSION_ROOT>/agents/` (never globalStorage fallback)
            if (this.storageService) {
                const syncResult = await this.storageService.syncFromFetchResult(result);
                Logger.info(
                    'AgentPanel',
                    `Extension root agents synced: ${syncResult.writtenFiles} file(s) at ${syncResult.managedRoot} (removedStale=${syncResult.removedStaleFiles})`
                );
            }

            await ConfigManager.setGithubSource(result.sourceUrl);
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
                Logger.warn('AgentPanel', `Skipped invalid agents: ${result.skippedErrors.join(' | ')}`);
                vscode.window.showWarningMessage(
                    `Loaded ${result.agents.length} agent(s) via ${modeLabel}; skipped ${result.skippedErrors.length} issue(s): ${result.skippedErrors[0]}`
                );
            } else {
                vscode.window.showInformationMessage(
                    `AI Agent Hub: Loaded ${result.agents.length} agent(s) via ${modeLabel}.`
                );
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
        } catch (err: any) {
            const errorMsg = err?.message || String(err);
            Logger.error('AgentPanel', `GitHub refresh failed: ${errorMsg}`);

            const cached = this.cacheService.get();
            const fallbackAgents = (cached && cached.agents.length > 0)
                ? cached.agents
                : this.registry.getAll();
            const usingCache = Boolean(cached && cached.agents.length > 0);

            if (usingCache) {
                vscode.window.showWarningMessage(
                    `GitHub refresh failed (${errorMsg}). Showing last cached agents.`
                );
            } else {
                vscode.window.showErrorMessage(`GitHub refresh failed: ${errorMsg}`);
            }

            this.postMessage({
                type: 'agentsRefreshError',
                message: errorMsg,
                fallbackAgents,
                usingCache,
                githubSource: ConfigManager.githubSource || cached?.sourceUrl || url,
                lastRefreshedAt: cached?.lastRefreshedAt || null
            });
        } finally {
            this.isRefreshing = false;
        }
    }

    private postMessage(message: any): void {
        try {
            void this._panel.webview.postMessage(message);
        } catch {
            // Ignore postMessage errors if panel was disposed mid-flight
        }
    }

    private _getHtmlForWebview(webview: vscode.Webview): string {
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

    private generateNonce(): string {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        let result = '';
        for (let i = 0; i < 32; i++) {
            result += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return result;
    }
}
