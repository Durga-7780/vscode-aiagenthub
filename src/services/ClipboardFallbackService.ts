import * as vscode from 'vscode';
import { AgentDefinition, ExecutionResult } from '../core/agent/AgentDefinition';
import { Logger } from './Logger';

export class ClipboardFallbackService {
    /**
     * Writes and verifies the prompt on the system clipboard without showing UI notifications.
     * Callers can use this when they need to focus a chat panel before displaying the paste prompt.
     */
    public async writePrompt(
        prompt: string,
        agent: AgentDefinition
    ): Promise<{ ok: boolean; error?: string; verified: boolean }> {
        try {
            if (!vscode.env?.clipboard || typeof vscode.env.clipboard.writeText !== 'function') {
                throw new Error('Clipboard API (vscode.env.clipboard.writeText) is unavailable in this editor.');
            }

            await vscode.env.clipboard.writeText(prompt);

            let verified = false;
            try {
                if (typeof vscode.env.clipboard.readText === 'function') {
                    const readBack = await vscode.env.clipboard.readText();
                    verified = readBack.length > 0 && readBack.includes(agent.name);
                    Logger.info(
                        'ClipboardFallback',
                        `Clipboard write verification: ${verified ? 'OK' : 'mismatch/empty'} (readBack=${readBack.length} chars)`
                    );
                }
            } catch (verifyErr: any) {
                Logger.warn(
                    'ClipboardFallback',
                    `Clipboard read-back check skipped: ${verifyErr?.message || String(verifyErr)}`
                );
            }

            return { ok: true, verified };
        } catch (err: any) {
            const errMsg = err?.message || String(err);
            Logger.error('ClipboardFallback', `Failed to write prompt for "${agent.id}" to clipboard: ${errMsg}`);
            return { ok: false, error: errMsg, verified: false };
        }
    }

    public async copyPrompt(
        prompt: string,
        agent: AgentDefinition,
        ide: string,
        reason?: string,
        providerId?: string,
        providerLabel?: string,
        chatOpened?: boolean
    ): Promise<ExecutionResult> {
        const target = providerLabel || this.formatIdeName(ide);
        Logger.info(
            'ClipboardFallback',
            `Copying prompt for agent="${agent.id}" (${prompt.length} chars) target="${target}" chatOpened=${Boolean(chatOpened)}`
        );

        const writeResult = await this.writePrompt(prompt, agent);
        if (!writeResult.ok) {
            const message = `Failed to copy prompt for "${agent.name}" to clipboard: ${writeResult.error}. Open the "AI Agent Hub" Output panel for details.`;
            vscode.window.showErrorMessage(message);
            return {
                status: 'failed',
                message,
                ide,
                providerId,
                providerLabel,
                agentId: agent.id
            };
        }

        const pasteTarget = ide === 'antigravity'
            ? 'Google Antigravity Agent chat'
            : (ide === 'cursor' ? 'Cursor chat' : `${target} chat`);
        const prefix = reason ? `${reason} ` : '';
        const openHint = chatOpened
            ? `Paste it (Ctrl+V / Cmd+V) into ${pasteTarget} to run it.`
            : `Open ${pasteTarget} and paste it (Ctrl+V / Cmd+V) to run it.`;
        const message = `${prefix}The complete prompt for "${agent.name}" (${prompt.length} chars) was copied to your clipboard. ${openHint}`;

        vscode.window.showInformationMessage(message);
        return {
            status: 'copied',
            message,
            ide,
            providerId,
            providerLabel,
            agentId: agent.id
        };
    }

    private formatIdeName(ide: string): string {
        switch (ide) {
            case 'antigravity':
                return 'Google Antigravity';
            case 'cursor':
                return 'Cursor';
            default:
                return 'VS Code';
        }
    }
}
