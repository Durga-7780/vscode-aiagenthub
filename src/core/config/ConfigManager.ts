import * as vscode from 'vscode';
import { ChatProviderId } from '../agent/AgentDefinition';

export class ConfigManager {
    private static readonly SECTION = 'aiAgentHub';

    static get agentsPath(): string {
        return vscode.workspace.getConfiguration(this.SECTION).get<string>('agentsPath') || '';
    }

    static get githubSource(): string {
        return (vscode.workspace.getConfiguration(this.SECTION).get<string>('githubSource') || '').trim();
    }

    static async setGithubSource(url: string): Promise<void> {
        await vscode.workspace
            .getConfiguration(this.SECTION)
            .update('githubSource', url.trim(), vscode.ConfigurationTarget.Global);
    }

    static get selectedProvider(): ChatProviderId | '' {
        const value = (vscode.workspace.getConfiguration(this.SECTION).get<string>('selectedProvider') || '').trim();
        if (value === 'copilot' || value === 'codex' || value === 'claude') {
            return value;
        }
        return '';
    }

    static async setSelectedProvider(providerId: ChatProviderId | ''): Promise<void> {
        await vscode.workspace
            .getConfiguration(this.SECTION)
            .update('selectedProvider', providerId, vscode.ConfigurationTarget.Global);
    }

    static get defaultAgent(): string {
        return vscode.workspace.getConfiguration(this.SECTION).get<string>('defaultAgent') || '';
    }

    static get defaultAdapter(): string {
        return (vscode.workspace.getConfiguration(this.SECTION).get<string>('defaultAdapter') || '').trim();
    }

    static get enableTelemetry(): boolean {
        return vscode.workspace.getConfiguration(this.SECTION).get<boolean>('enableTelemetry') || false;
    }
}
