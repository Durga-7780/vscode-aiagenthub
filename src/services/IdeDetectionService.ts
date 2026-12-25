import * as vscode from 'vscode';
import { IdeAdapter } from '../adapters/IdeAdapter';
import { VsCodeAdapter } from '../adapters/vscode/VsCodeAdapter';
import { CursorAdapter } from '../adapters/cursor/CursorAdapter';
import { AntigravityAdapter } from '../adapters/antigravity/AntigravityAdapter';
import { ClaudeAdapter } from '../adapters/claude/ClaudeAdapter';
import { ChatProviderService } from './ChatProviderService';
import { ClipboardFallbackService } from './ClipboardFallbackService';

export type DetectedIdeId = 'vscode' | 'cursor' | 'antigravity';

export interface IntegrationStatus {
    id: string;
    displayName: string;
    available: boolean;
}

export interface IdeEnvironment {
    ide: DetectedIdeId;
    appName: string;
    integrations: IntegrationStatus[];
}

export class IdeDetectionService {
    private adapters: IdeAdapter[];
    public readonly chatProviderService: ChatProviderService;
    public readonly clipboardFallback: ClipboardFallbackService;

    constructor() {
        this.chatProviderService = new ChatProviderService();
        this.clipboardFallback = new ClipboardFallbackService();

        this.adapters = [
            new VsCodeAdapter(this.chatProviderService, this.clipboardFallback),
            new CursorAdapter(this.clipboardFallback),
            new AntigravityAdapter(this.clipboardFallback),
            new ClaudeAdapter(this.clipboardFallback)
        ];
    }

    public detectCurrentIde(): DetectedIdeId {
        const appName = (vscode.env.appName || '').toLowerCase();
        const uriScheme = (vscode.env.uriScheme || '').toLowerCase();

        if (appName.includes('antigravity') || uriScheme.includes('antigravity')) {
            return 'antigravity';
        }
        if (appName.includes('cursor') || uriScheme.includes('cursor') || process.env.CURSOR_APP === 'true') {
            return 'cursor';
        }
        return 'vscode';
    }

    public async detectEnvironment(): Promise<IdeEnvironment> {
        const currentIde = this.detectCurrentIde();
        const integrations: IntegrationStatus[] = [];

        for (const adapter of this.adapters) {
            let isAvailable = false;
            try {
                isAvailable = await adapter.isAvailable();
            } catch (err) {
                console.warn(`Adapter ${adapter.id} availability check failed:`, err);
            }
            integrations.push({
                id: adapter.id,
                displayName: adapter.displayName,
                available: isAvailable
            });
        }

        return {
            ide: currentIde,
            appName: vscode.env.appName || currentIde,
            integrations
        };
    }

    public getAdapter(id: string): IdeAdapter | undefined {
        return this.adapters.find(a => a.id === id);
    }

    public getActiveAdapter(overrideAdapterId?: string): IdeAdapter {
        if (overrideAdapterId) {
            const override = this.getAdapter(overrideAdapterId);
            if (override) {
                return override;
            }
        }
        const currentIde = this.detectCurrentIde();
        return this.getAdapter(currentIde) || this.getAdapter('vscode')!;
    }

    public getAdapters(): IdeAdapter[] {
        return this.adapters;
    }
}
