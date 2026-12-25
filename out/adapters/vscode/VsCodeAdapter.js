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
exports.VsCodeAdapter = void 0;
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const ChatProviderService_1 = require("../../services/ChatProviderService");
const ClipboardFallbackService_1 = require("../../services/ClipboardFallbackService");
const Logger_1 = require("../../services/Logger");
class VsCodeAdapter {
    chatProviderService;
    clipboardFallback;
    id = 'vscode';
    displayName = 'Visual Studio Code';
    activeAgent = null;
    participant = null;
    agentsDir = null;
    constructor(chatProviderService = new ChatProviderService_1.ChatProviderService(), clipboardFallback = new ClipboardFallbackService_1.ClipboardFallbackService()) {
        this.chatProviderService = chatProviderService;
        this.clipboardFallback = clipboardFallback;
    }
    async isAvailable() {
        const appName = (vscode.env.appName || '').toLowerCase();
        const uriScheme = (vscode.env.uriScheme || '').toLowerCase();
        const isCursor = appName.includes('cursor') || uriScheme.includes('cursor') || process.env.CURSOR_APP === 'true';
        const isAntigravity = appName.includes('antigravity') || uriScheme.includes('antigravity');
        return !isCursor && !isAntigravity;
    }
    async activate(context) {
        if (context) {
            this.agentsDir = vscode.Uri.joinPath(context.extensionUri, 'agents').fsPath;
        }
        Logger_1.Logger.info('VsCodeAdapter', `Activating (agentsDir="${this.agentsDir || 'unknown'}")...`);
        if (typeof vscode.chat === 'undefined' || typeof vscode.chat.createChatParticipant !== 'function') {
            Logger_1.Logger.info('VsCodeAdapter', 'vscode.chat.createChatParticipant API is unavailable; skipping chat participant registration.');
            return;
        }
        const handler = async (request, _chatContext, stream, token) => {
            if (!this.activeAgent) {
                stream.markdown('Please select an agent from AI Agent Hub first.');
                return;
            }
            let userPrompt = request.prompt;
            if (!userPrompt || userPrompt.trim() === '') {
                userPrompt = 'Please execute your instructions to implement the project based on the requirement document in this workspace. Follow all steps in your instructions carefully.';
            }
            try {
                let targetModel = request.model;
                if (!targetModel) {
                    if (typeof vscode.lm === 'undefined' || typeof vscode.lm.selectChatModels !== 'function') {
                        stream.markdown('Language Model API is not available in this editor.');
                        return;
                    }
                    const models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
                    if (models.length === 0) {
                        stream.markdown('No Copilot models are available. Please make sure GitHub Copilot is installed and active.');
                        return;
                    }
                    targetModel = models[0];
                }
                const agentsDirNote = this.agentsDir
                    ? `\nAI_AGENT_HUB_AGENTS_DIR: ${this.agentsDir}\nAGENT_HUB_AGENTS_DIR: ${this.agentsDir}\nMANIFEST_PATH: ${path.join(this.agentsDir, 'agents.json')}\nDo NOT ask the user for the extension directory or search Downloads.\n`
                    : '';
                const messages = [
                    vscode.LanguageModelChatMessage.User(`You are an AI Agent operating under these instructions:${agentsDirNote}\n\n${this.activeAgent.instructions}\n\nIMPORTANT: You are running inside a formal Tool Calling API. DO NOT output plain-text Copilot tool strings like 'to=functions.exec' or 'to=functions.exec_code'. You MUST strictly use the JSON-based LanguageModelChatTool provided in your context.`),
                    vscode.LanguageModelChatMessage.User(userPrompt)
                ];
                let isDone = false;
                while (!isDone) {
                    isDone = true;
                    const availableTools = vscode.lm.tools
                        ? vscode.lm.tools.map(t => ({
                            name: t.name,
                            description: t.description,
                            inputSchema: t.inputSchema
                        }))
                        : [];
                    const chatResponse = await targetModel.sendRequest(messages, {
                        justification: 'AI Agent Hub requires tool access to execute implementation steps.',
                        tools: availableTools
                    }, token);
                    for await (const fragment of chatResponse.stream) {
                        if (fragment instanceof vscode.LanguageModelTextPart) {
                            stream.markdown(fragment.value);
                        }
                        else if (fragment instanceof vscode.LanguageModelToolCallPart) {
                            isDone = false;
                            stream.markdown(`\n\n*Running tool: ${fragment.name}*\n\n`);
                            let toolResultParts = [];
                            try {
                                const toolResult = await vscode.lm.invokeTool(fragment.name, {
                                    input: fragment.input,
                                    toolInvocationToken: request.toolInvocationToken
                                }, token);
                                toolResultParts = toolResult.content || [];
                            }
                            catch (e) {
                                toolResultParts = [new vscode.LanguageModelTextPart(`Error executing tool: ${e.message}`)];
                            }
                            messages.push(vscode.LanguageModelChatMessage.Assistant([fragment]));
                            messages.push(vscode.LanguageModelChatMessage.User([
                                new vscode.LanguageModelToolResultPart(fragment.callId, toolResultParts),
                                new vscode.LanguageModelTextPart('Tool execution completed. Please continue evaluating your next task or provide a final summary.')
                            ]));
                        }
                    }
                }
            }
            catch (error) {
                if (typeof vscode.LanguageModelError !== 'undefined' && error instanceof vscode.LanguageModelError) {
                    stream.markdown(`AI Response Error: ${error.message}`);
                }
                else {
                    stream.markdown(`An unexpected error occurred: ${error?.message || String(error)}`);
                }
            }
        };
        try {
            this.participant = vscode.chat.createChatParticipant('ai-agent-hub.chat', handler);
            if (context) {
                this.participant.iconPath = vscode.Uri.joinPath(context.extensionUri, 'resources', 'icon.svg');
                context.subscriptions.push(this.participant);
            }
            Logger_1.Logger.info('VsCodeAdapter', 'Registered @ai-agent-hub chat participant.');
        }
        catch (err) {
            Logger_1.Logger.warn('VsCodeAdapter', `Failed to register chat participant (continuing): ${err?.message || String(err)}`);
            this.participant = null;
        }
    }
    async sendAgent(agent) {
        this.activeAgent = agent;
        Logger_1.Logger.info('VsCodeAdapter', `Active agent set to: ${agent.name}`);
        vscode.window.showInformationMessage(`${agent.name} is selected. You can now chat with @ai-agent-hub.`);
        try {
            await vscode.commands.executeCommand('workbench.action.chat.open', {
                query: '@ai-agent-hub ',
                isPartialQuery: true
            });
        }
        catch (e) {
            Logger_1.Logger.warn('VsCodeAdapter', `Failed to open chat: ${e?.message || String(e)}`);
        }
    }
    async sendPrompt(prompt) {
        try {
            await vscode.commands.executeCommand('workbench.action.chat.open', {
                query: `@ai-agent-hub ${prompt}`,
                isPartialQuery: true
            });
        }
        catch {
            await this.clipboardFallback.copyPrompt(prompt, { id: 'prompt', name: 'Prompt', description: '', version: '1.0.0' }, this.id, 'Could not automatically open chat.', 'copilot', 'GitHub Copilot', false);
        }
    }
    async executePrompt(prompt, agent, options) {
        this.activeAgent = agent;
        // Fresh detection ensures newly installed or lazily activated providers are reflected
        const providers = await this.chatProviderService.detectProviders();
        const availableProviders = providers.filter(p => p.available);
        if (availableProviders.length === 0) {
            return this.clipboardFallback.copyPrompt(prompt, agent, this.id, 'No supported chat provider (GitHub Copilot, Codex, or Claude) is currently available in VS Code.', undefined, 'VS Code', false);
        }
        const requestedId = options?.providerId;
        const targetProvider = requestedId
            ? availableProviders.find(p => p.id === requestedId)
            : availableProviders[0];
        if (!targetProvider) {
            const message = `Selected provider "${requestedId}" is unavailable or not installed.`;
            Logger_1.Logger.warn('VsCodeAdapter', message);
            vscode.window.showWarningMessage(message);
            return {
                status: 'unavailable',
                message,
                ide: this.id,
                providerId: requestedId,
                agentId: agent.id
            };
        }
        options?.onStatus?.('opening', `Opening ${targetProvider.label} chat...`);
        if (targetProvider.id === 'copilot' && targetProvider.openCommand === 'workbench.action.chat.open') {
            try {
                Logger_1.Logger.info('VsCodeAdapter', `Submitting prompt (${prompt.length} chars) to Copilot Chat via workbench.action.chat.open`);
                await vscode.commands.executeCommand('workbench.action.chat.open', {
                    query: prompt,
                    isPartialQuery: false
                });
                const message = `Prompt submitted to GitHub Copilot Chat for "${agent.name}".`;
                return {
                    status: 'submitted',
                    message,
                    ide: this.id,
                    providerId: targetProvider.id,
                    providerLabel: targetProvider.label,
                    agentId: agent.id
                };
            }
            catch (err) {
                Logger_1.Logger.warn('VsCodeAdapter', `Copilot auto-submit failed, falling back to clipboard: ${err?.message || String(err)}`);
                return this.clipboardFallback.copyPrompt(prompt, agent, this.id, 'GitHub Copilot Chat could not accept the prompt automatically.', targetProvider.id, targetProvider.label, false);
            }
        }
        // Codex and Claude Code expose no documented public prompt-submit API.
        let opened = false;
        if (targetProvider.openCommand) {
            try {
                Logger_1.Logger.info('VsCodeAdapter', `Opening ${targetProvider.label} via "${targetProvider.openCommand}"...`);
                await vscode.commands.executeCommand(targetProvider.openCommand);
                opened = true;
            }
            catch (err) {
                Logger_1.Logger.warn('VsCodeAdapter', `Failed to open ${targetProvider.label} (${targetProvider.openCommand}): ${err?.message || String(err)}`);
            }
        }
        const reason = opened
            ? `${targetProvider.label} opened, but it does not expose a supported API for automatic prompt submission.`
            : `${targetProvider.label} could not be opened automatically and does not support programmatic prompt submission.`;
        return this.clipboardFallback.copyPrompt(prompt, agent, this.id, reason, targetProvider.id, targetProvider.label, opened);
    }
}
exports.VsCodeAdapter = VsCodeAdapter;
//# sourceMappingURL=VsCodeAdapter.js.map