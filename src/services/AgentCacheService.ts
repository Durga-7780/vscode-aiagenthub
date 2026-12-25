import * as vscode from 'vscode';
import { AgentCacheData, AgentDefinition, CentralAgentManifest } from '../core/agent/AgentDefinition';

export interface SaveCacheMetadata {
    schemaVersion?: number | string;
    resolvedMode?: 'manifest' | 'legacy-manifest' | 'directory';
    resolvedBranch?: string;
    resolvedLocation?: string;
    manifest?: CentralAgentManifest;
}

export class AgentCacheService {
    private static readonly CACHE_KEY = 'aiAgentHub.agentCache.v2';
    private static readonly LEGACY_CACHE_KEY = 'aiAgentHub.agentCache.v1';

    constructor(private readonly globalState: vscode.Memento) {}

    public get(): AgentCacheData | undefined {
        const cached = this.globalState.get<AgentCacheData>(AgentCacheService.CACHE_KEY)
            || this.globalState.get<AgentCacheData>(AgentCacheService.LEGACY_CACHE_KEY);
        if (!cached || !Array.isArray(cached.agents)) {
            return undefined;
        }
        return cached;
    }

    /**
     * Persists the manifest metadata together with all hydrated agent definitions
     * (including full prompt instructions and supportingFiles contents).
     */
    public async save(
        agents: AgentDefinition[],
        sourceUrl: string,
        meta?: SaveCacheMetadata
    ): Promise<AgentCacheData> {
        const payload: AgentCacheData = {
            schemaVersion: meta?.schemaVersion,
            resolvedMode: meta?.resolvedMode,
            resolvedBranch: meta?.resolvedBranch,
            resolvedLocation: meta?.resolvedLocation,
            manifest: meta?.manifest,
            agents,
            sourceUrl,
            lastRefreshedAt: new Date().toISOString()
        };
        await this.globalState.update(AgentCacheService.CACHE_KEY, payload);
        return payload;
    }

    public getAgents(): AgentDefinition[] {
        return this.get()?.agents || [];
    }

    public getLastRefreshedAt(): string | undefined {
        return this.get()?.lastRefreshedAt;
    }

    public getSourceUrl(): string | undefined {
        return this.get()?.sourceUrl;
    }
}
