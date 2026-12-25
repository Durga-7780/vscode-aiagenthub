import * as vscode from 'vscode';
import { ExecutionOptions, IdeAdapter } from '../IdeAdapter';
import { AgentDefinition, ExecutionResult } from '../../core/agent/AgentDefinition';
import { ClipboardFallbackService } from '../../services/ClipboardFallbackService';

/**
 * Helper adapter for detecting/opening Anthropic Claude Code extension in VS Code.
 * Automatic prompt submission is not supported by Claude Code's public extension API.
 */
export class ClaudeAdapter implements IdeAdapter {
    id = 'claude';
    displayName = 'Claude';

    private static readonly OPEN_COMMANDS = [
        'claude-vscode.sidebar.open',
        'claude-vscode.editor.open',
        'claude-vscode.editor.openLast',
        'claude-vscode.newConversation',
        'claude-code.open'
    ];

    constructor(
        private readonly clipboardFallback: ClipboardFallbackService = new ClipboardFallbackService()
    ) {}

    async isAvailable(): Promise<boolean> {
        return vscode.extensions.all.some(ext => ext.id.toLowerCase() === 'anthropic.claude-code');
    }

    async activate(): Promise<void> {
        console.log('ClaudeAdapter activated');
    }

    async sendAgent(agent: AgentDefinition): Promise<void> {
        await this.executePrompt(agent.instructions || agent.description || agent.name, agent);
    }

    async sendPrompt(prompt: string): Promise<void> {
        await vscode.env.clipboard.writeText(prompt);
        vscode.window.showInformationMessage('Prompt copied to clipboard. Paste it into Claude chat to run it.');
    }

    async executePrompt(
        prompt: string,
        agent: AgentDefinition,
        options?: ExecutionOptions
    ): Promise<ExecutionResult> {
        options?.onStatus?.('opening', 'Opening Claude chat...');
        let opened = false;
        try {
            const commands = new Set(await vscode.commands.getCommands(true));
            const openCmd = ClaudeAdapter.OPEN_COMMANDS.find(c => commands.has(c));
            if (openCmd) {
                await vscode.commands.executeCommand(openCmd);
                opened = true;
            }
        } catch (err: any) {
            console.warn('[ClaudeAdapter] Failed to open Claude panel:', err?.message);
        }

        const reason = opened
            ? 'Claude opened, but it does not expose a supported API for automatic prompt submission.'
            : 'Claude does not expose a supported command for opening or submitting prompts automatically.';

        return this.clipboardFallback.copyPrompt(
            prompt,
            agent,
            'vscode',
            reason,
            'claude',
            'Claude'
        );
    }
}
