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
exports.activate = activate;
exports.deactivate = deactivate;
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const EventBus_1 = require("./core/events/EventBus");
const AgentRegistry_1 = require("./core/agent/AgentRegistry");
const AgentLoader_1 = require("./core/agent/AgentLoader");
const ConfigManager_1 = require("./core/config/ConfigManager");
const IdeDetectionService_1 = require("./services/IdeDetectionService");
const AgentService_1 = require("./services/AgentService");
const AgentCacheService_1 = require("./services/AgentCacheService");
const AgentExportService_1 = require("./services/AgentExportService");
const Logger_1 = require("./services/Logger");
const AgentTreeProvider_1 = require("./ui/AgentTreeProvider");
const AgentPanel_1 = require("./ui/AgentPanel");
async function activate(context) {
    const channel = Logger_1.Logger.init('AI Agent Hub');
    if (channel) {
        context.subscriptions.push(channel);
    }
    Logger_1.Logger.info('Extension', `Activating AI Agent Hub (appName="${vscode.env.appName || ''}", uriScheme="${vscode.env.uriScheme || ''}")`);
    const eventBus = new EventBus_1.EventBus();
    const registry = new AgentRegistry_1.AgentRegistry(eventBus);
    const agentLoader = new AgentLoader_1.AgentLoader(registry);
    const ideDetectionService = new IdeDetectionService_1.IdeDetectionService();
    const agentService = new AgentService_1.AgentService(registry, ideDetectionService, eventBus);
    const cacheService = new AgentCacheService_1.AgentCacheService(context.globalState);
    const exportService = new AgentExportService_1.AgentExportService();
    const treeProvider = new AgentTreeProvider_1.AgentTreeProvider(registry);
    context.subscriptions.push(vscode.window.registerTreeDataProvider('aiAgentHubSidebar', treeProvider));
    // Keep sidebar synchronized with registry mutations
    eventBus.on('agentRegistered', () => treeProvider.refresh());
    eventBus.on('agentRemoved', () => treeProvider.refresh());
    const loadLocalAgents = async () => {
        const customAgentsDir = ConfigManager_1.ConfigManager.agentsPath;
        if (customAgentsDir) {
            await agentLoader.loadFromDirectory(customAgentsDir);
            return;
        }
        await Promise.all([
            agentLoader.loadFromDirectory(path.join(context.extensionPath, 'agents')),
            agentLoader.loadFromDirectory(path.join(context.extensionPath, 'agents', 'examples'))
        ]);
    };
    const openDashboard = () => AgentPanel_1.AgentPanel.createOrShow(context.extensionUri, registry, ideDetectionService, agentService, cacheService, () => treeProvider.refresh());
    // Register Commands FIRST so an unavailable optional IDE API never prevents command registration
    context.subscriptions.push(vscode.commands.registerCommand('aiAgentHub.open', () => {
        openDashboard();
    }), vscode.commands.registerCommand('aiAgentHub.refreshAgents', async () => {
        const panel = openDashboard();
        await panel.promptForGitHubRefresh();
    }), vscode.commands.registerCommand('aiAgentHub.changeRepository', async () => {
        const panel = openDashboard();
        await panel.promptForGitHubRefresh();
    }), vscode.commands.registerCommand('aiAgentHub.selectAgent', async (agentId) => {
        if (!agentId) {
            const agents = registry.getAll().map(a => ({
                label: a.name,
                description: a.category || a.description,
                detail: a.description,
                id: a.id
            }));
            if (agents.length === 0) {
                vscode.window.showInformationMessage('No agents loaded yet. Open AI Agent Hub and click Refresh to load from GitHub.');
                return;
            }
            const picked = await vscode.window.showQuickPick(agents, { placeHolder: 'Select an Agent to run' });
            if (picked) {
                agentId = picked.id;
            }
        }
        if (agentId) {
            try {
                const result = await agentService.playAgent(agentId);
                if (result.status === 'submitted') {
                    vscode.window.showInformationMessage(result.message);
                }
                else if (result.status === 'failed') {
                    vscode.window.showErrorMessage(result.message);
                }
            }
            catch (e) {
                vscode.window.showErrorMessage(`Error: ${e?.message || String(e)}`);
            }
        }
    }), vscode.commands.registerCommand('aiAgentHub.exportAgent', async (agentId) => {
        const agents = registry.getAll();
        if (agents.length === 0) {
            vscode.window.showWarningMessage('No agents available to export.');
            return;
        }
        let targetAgent = agentId ? registry.getById(agentId) : undefined;
        if (!targetAgent) {
            const picked = await vscode.window.showQuickPick(agents.map(a => ({ label: a.name, description: a.description, id: a.id })), { placeHolder: 'Select an Agent to export files into the workspace' });
            if (!picked) {
                return;
            }
            targetAgent = registry.getById(picked.id);
        }
        if (!targetAgent) {
            return;
        }
        try {
            const currentIde = ideDetectionService.detectCurrentIde();
            const { targetDir } = await exportService.exportAgentsToWorkspace([targetAgent], currentIde);
            vscode.window.showInformationMessage(`Exported "${targetAgent.name}" files to ${targetDir}.`);
        }
        catch (e) {
            vscode.window.showErrorMessage(`Export failed: ${e?.message || String(e)}`);
        }
    }), vscode.commands.registerCommand('aiAgentHub.showIntegrations', async () => {
        const env = await ideDetectionService.detectEnvironment();
        const lines = [
            `Detected IDE: ${env.ide} (${env.appName})`,
            '',
            'Adapters:',
            ...env.integrations.map(i => `- ${i.displayName} (${i.id}): ${i.available ? 'Available' : 'Not Available'}`)
        ];
        if (env.ide === 'vscode') {
            const providers = await ideDetectionService.chatProviderService.detectProviders();
            lines.push('');
            lines.push('VS Code Chat Providers:');
            if (providers.length === 0) {
                lines.push('- None detected');
            }
            else {
                for (const p of providers) {
                    lines.push(`- ${p.label}: Installed (${p.supportsAutoSubmit ? 'Auto-submit supported' : 'Clipboard fallback'})`);
                }
            }
        }
        vscode.window.showInformationMessage(`AI Agent Hub Integrations\n\n${lines.join('\n')}`, { modal: true });
    }), vscode.commands.registerCommand('aiAgentHub.reloadConfiguration', async () => {
        await loadLocalAgents();
        treeProvider.refresh();
        await AgentPanel_1.AgentPanel.refreshState();
        vscode.window.showInformationMessage('AI Agent Hub configuration reloaded.');
    }));
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('aiAgentHub.agentsPath') || e.affectsConfiguration('aiAgentHub.defaultAdapter')) {
            void vscode.commands.executeCommand('aiAgentHub.reloadConfiguration');
        }
    }));
    // Initialize active IDE adapter safely (never crash extension activation)
    const activeAdapter = ideDetectionService.getActiveAdapter(ConfigManager_1.ConfigManager.defaultAdapter || undefined);
    try {
        await activeAdapter.activate(context);
    }
    catch (err) {
        console.warn(`Adapter ${activeAdapter.id} activation failed (continuing):`, err?.message || err);
    }
    // Load cached agents immediately if available, else bundled local agents
    const cached = cacheService.get();
    if (cached && cached.agents.length > 0) {
        registry.replaceAll(cached.agents);
        treeProvider.refresh();
    }
    else {
        setTimeout(() => {
            loadLocalAgents()
                .then(() => {
                treeProvider.refresh();
                void AgentPanel_1.AgentPanel.refreshState();
                if (!context.globalState.get('agentsDashboardOpened')) {
                    openDashboard();
                    void context.globalState.update('agentsDashboardOpened', true);
                }
            })
                .catch(console.error);
        }, 0);
    }
}
function deactivate() { }
//# sourceMappingURL=extension.js.map