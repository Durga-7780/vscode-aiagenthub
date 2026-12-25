import * as vscode from 'vscode';
import { ExecutionOptions, IdeAdapter } from '../IdeAdapter';
import { AgentDefinition, ExecutionResult } from '../../core/agent/AgentDefinition';
import { ClipboardFallbackService } from '../../services/ClipboardFallbackService';
import { Logger } from '../../services/Logger';

export class CursorAdapter implements IdeAdapter {
    id = 'cursor';
    displayName = 'Cursor';

    private static readonly CHAT_OPEN_COMMANDS = [
        'composer.newAgentChat',
        'aichat.newchataction',
        'workbench.action.chat.open'
    ];

    constructor(
        private readonly clipboardFallback: ClipboardFallbackService = new ClipboardFallbackService()
    ) {}

    async isAvailable(): Promise<boolean> {
        const appName = (vscode.env.appName || '').toLowerCase();
        const uriScheme = (vscode.env.uriScheme || '').toLowerCase();
        return appName.includes('cursor') || uriScheme.includes('cursor') || process.env.CURSOR_APP === 'true';
    }

    async activate(): Promise<void> {
        Logger.info('CursorAdapter', `Activated (appName="${vscode.env.appName || ''}", uriScheme="${vscode.env.uriScheme || ''}")`);
    }

    async sendAgent(agent: AgentDefinition): Promise<void> {
        await this.executePrompt(agent.instructions || agent.description || agent.name, agent);
    }

    async sendPrompt(prompt: string): Promise<void> {
        const opened = await this.openNativeChat();
        await this.clipboardFallback.copyPrompt(
            prompt,
            { id: 'prompt', name: 'Prompt', description: '', version: '1.0.0' },
            this.id,
            'Direct prompt submission is not supported by public extension APIs in Cursor.',
            'cursor',
            'Cursor',
            Boolean(opened)
        );
    }

    async executePrompt(
        prompt: string,
        agent: AgentDefinition,
        options?: ExecutionOptions
    ): Promise<ExecutionResult> {
        options?.onStatus?.('opening', 'Opening Cursor chat...');
        const openedCommand = await this.openNativeChat();

        const reason = openedCommand
            ? `Opened Cursor chat (${openedCommand}), but Cursor does not provide a supported public extension API for automatic prompt submission.`
            : 'Cursor does not provide a supported public extension API for opening chat or submitting prompts automatically.';

        return this.clipboardFallback.copyPrompt(
            prompt,
            agent,
            this.id,
            reason,
            'cursor',
            'Cursor',
            Boolean(openedCommand)
        );
    }

    private async openNativeChat(): Promise<string | undefined> {
        let commands: Set<string>;
        try {
            commands = new Set(await vscode.commands.getCommands(true));
        } catch (err: any) {
            Logger.warn('CursorAdapter', `getCommands failed: ${err?.message || String(err)}`);
            return undefined;
        }

        for (const cmd of CursorAdapter.CHAT_OPEN_COMMANDS) {
            if (!commands.has(cmd)) {
                continue;
            }
            try {
                Logger.info('CursorAdapter', `Invoking "${cmd}"...`);
                await vscode.commands.executeCommand(cmd);
                return cmd;
            } catch (err: any) {
                Logger.warn('CursorAdapter', `Command "${cmd}" failed: ${err?.message || String(err)}`);
            }
        }
        return undefined;
    }
}
