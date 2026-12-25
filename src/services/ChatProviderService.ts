import * as vscode from 'vscode';
import { ChatProviderId, ChatProviderInfo } from '../core/agent/AgentDefinition';
import { Logger } from './Logger';

interface ContributedCommand {
    command?: string;
    title?: string;
}

export class ChatProviderService {
    private static readonly COPILOT_IDS = new Set(['github.copilot-chat', 'github.copilot']);
    private static readonly CODEX_IDS = new Set(['openai.chatgpt']);
    private static readonly CLAUDE_IDS = new Set(['anthropic.claude-code']);

    private static readonly CODEX_OPEN_CANDIDATES = [
        'chatgpt.newChat',
        'chatgpt.openSidebar',
        'chatgpt.newCodexPanel'
    ];

    private static readonly CLAUDE_OPEN_CANDIDATES = [
        'claude-vscode.sidebar.open',
        'claude-vscode.editor.open',
        'claude-vscode.editor.openLast',
        'claude-vscode.newConversation',
        'claude-code.open'
    ];

    /**
     * Detects installed AND usable chat providers in VS Code by inspecting
     * actual installed extension metadata, registered commands, and LM API models.
     * Never marks a provider available solely from an assumed extension ID.
     */
    public async detectProviders(): Promise<ChatProviderInfo[]> {
        const extensions = vscode.extensions.all || [];
        const registeredCommands = await this.getRegisteredCommands();
        const providers: ChatProviderInfo[] = [];

        Logger.info(
            'ChatProviderService',
            `Scanning ${extensions.length} installed extensions and ${registeredCommands.size} registered commands.`
        );

        // 1. GitHub Copilot — verify registered chat command OR active Copilot LM models
        const copilotExt = extensions.find(ext => ChatProviderService.COPILOT_IDS.has(ext.id.toLowerCase()));
        const hasChatOpen = registeredCommands.has('workbench.action.chat.open');
        const hasCopilotLmModel = await this.hasCopilotLmModel();

        if ((copilotExt && (hasChatOpen || hasCopilotLmModel)) || hasCopilotLmModel) {
            providers.push({
                id: 'copilot',
                label: 'GitHub Copilot',
                extensionId: copilotExt?.id,
                available: true,
                supportsAutoSubmit: hasChatOpen,
                openCommand: hasChatOpen ? 'workbench.action.chat.open' : undefined
            });
            Logger.info(
                'ChatProviderService',
                `Detected GitHub Copilot (ext=${copilotExt?.id || 'lm-only'}, active=${Boolean(copilotExt?.isActive)}, hasChatOpen=${hasChatOpen}, hasLmModel=${hasCopilotLmModel})`
            );
        } else if (copilotExt) {
            Logger.warn(
                'ChatProviderService',
                `Extension ${copilotExt.id} is installed, but neither workbench.action.chat.open nor Copilot LM models are available.`
            );
        }

        // 2. OpenAI Codex — verify actual registered or contributed command on installed extension
        const codexExt = extensions.find(ext => ChatProviderService.CODEX_IDS.has(ext.id.toLowerCase()));
        if (codexExt) {
            const declared = this.getContributedCommandIds(codexExt);
            const openCommand = this.findVerifiedCommand(
                registeredCommands,
                declared,
                ChatProviderService.CODEX_OPEN_CANDIDATES,
                /(chatgpt|codex).*(open|new|sidebar|chat|panel)/i
            );
            if (openCommand) {
                providers.push({
                    id: 'codex',
                    label: 'Codex',
                    extensionId: codexExt.id,
                    available: true,
                    supportsAutoSubmit: false,
                    openCommand
                });
                Logger.info(
                    'ChatProviderService',
                    `Detected Codex (ext=${codexExt.id}, active=${codexExt.isActive}, openCommand=${openCommand})`
                );
            } else {
                Logger.warn(
                    'ChatProviderService',
                    `Extension ${codexExt.id} is installed, but no supported chat/sidebar open command was found.`
                );
            }
        }

        // 3. Claude Code — verify actual registered or contributed command on installed extension
        const claudeExt = extensions.find(ext => ChatProviderService.CLAUDE_IDS.has(ext.id.toLowerCase()));
        if (claudeExt) {
            const declared = this.getContributedCommandIds(claudeExt);
            const openCommand = this.findVerifiedCommand(
                registeredCommands,
                declared,
                ChatProviderService.CLAUDE_OPEN_CANDIDATES,
                /(claude).*(open|new|sidebar|chat|editor)/i
            );
            if (openCommand) {
                providers.push({
                    id: 'claude',
                    label: 'Claude',
                    extensionId: claudeExt.id,
                    available: true,
                    supportsAutoSubmit: false,
                    openCommand
                });
                Logger.info(
                    'ChatProviderService',
                    `Detected Claude (ext=${claudeExt.id}, active=${claudeExt.isActive}, openCommand=${openCommand})`
                );
            } else {
                Logger.warn(
                    'ChatProviderService',
                    `Extension ${claudeExt.id} is installed, but no supported chat/sidebar open command was found.`
                );
            }
        }

        Logger.info(
            'ChatProviderService',
            `Detection complete. Available providers: ${providers.map(p => p.id).join(', ') || 'none'}`
        );
        return providers;
    }

    public async getProviderById(id: ChatProviderId): Promise<ChatProviderInfo | undefined> {
        const providers = await this.detectProviders();
        return providers.find(p => p.id === id);
    }

    private async getRegisteredCommands(): Promise<Set<string>> {
        try {
            const allCommands = await vscode.commands.getCommands(true);
            return new Set(allCommands);
        } catch (err: any) {
            Logger.warn('ChatProviderService', `Could not enumerate registered commands: ${err?.message || String(err)}`);
            return new Set();
        }
    }

    private getContributedCommandIds(ext: vscode.Extension<any>): Set<string> {
        const set = new Set<string>();
        const cmds: ContributedCommand[] | undefined = ext.packageJSON?.contributes?.commands;
        if (Array.isArray(cmds)) {
            for (const c of cmds) {
                if (c && typeof c.command === 'string') {
                    set.add(c.command);
                }
            }
        }
        return set;
    }

    private findVerifiedCommand(
        registeredCommands: Set<string>,
        declaredByExtension: Set<string>,
        preferredCandidates: string[],
        fallbackPattern: RegExp
    ): string | undefined {
        // 1. Prefer known candidate if actually registered right now
        for (const cmd of preferredCandidates) {
            if (registeredCommands.has(cmd)) {
                return cmd;
            }
        }
        // 2. Next prefer known candidate declared in the installed extension's package.json (handles lazy activation)
        for (const cmd of preferredCandidates) {
            if (declaredByExtension.has(cmd)) {
                return cmd;
            }
        }
        // 3. Fall back to a command actually declared by the extension itself matching the chat/open pattern
        for (const cmd of declaredByExtension) {
            if (fallbackPattern.test(cmd) && (registeredCommands.has(cmd) || declaredByExtension.has(cmd))) {
                return cmd;
            }
        }
        return undefined;
    }

    private async hasCopilotLmModel(): Promise<boolean> {
        if (typeof vscode.lm === 'undefined' || typeof vscode.lm.selectChatModels !== 'function') {
            return false;
        }
        try {
            const models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
            return Array.isArray(models) && models.length > 0;
        } catch (err: any) {
            Logger.warn('ChatProviderService', `LM model query failed: ${err?.message || String(err)}`);
            return false;
        }
    }
}
