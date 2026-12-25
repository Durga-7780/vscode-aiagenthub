export interface AgentSupportingFile {
    path: string;
    content: string;
}

export interface ManifestSupportingFileEntry {
    path: string;
    label?: string;
}

export interface ManifestAgentEntry {
    id: string;
    name: string;
    filename?: string;
    promptPath: string;
    tooltip?: string;
    description?: string;
    category?: string;
    version?: string;
    tags?: string[];
    enabled?: boolean;
    supportingFiles?: Array<string | ManifestSupportingFileEntry>;
    tools?: string[];
    capabilities?: string[];
    supportedAdapters?: string[];
    metadata?: Record<string, unknown>;
}

export interface CentralAgentManifest {
    schemaVersion: number | string;
    agents: ManifestAgentEntry[];
}

export interface AgentDefinition {
    id: string;
    name: string;
    description: string;
    version: string;
    filename?: string;
    promptPath?: string;
    tooltip?: string;
    enabled?: boolean;
    instructions?: string;
    skillFile?: string;
    path?: string;
    agentJson?: string;
    templates?: string[];
    declaredSupportingFiles?: string[];
    supportingFiles?: AgentSupportingFile[];
    tools?: string[];
    capabilities?: string[];
    tags?: string[];
    supportedAdapters?: string[];
    metadata?: Record<string, unknown>;
    category?: string;
    executable?: boolean;
    inputDescription?: string;
    outputDescription?: string;
}

export type ChatProviderId = 'copilot' | 'codex' | 'claude';

export interface ChatProviderInfo {
    id: ChatProviderId;
    label: string;
    extensionId?: string;
    available: boolean;
    supportsAutoSubmit: boolean;
    openCommand?: string;
    submitCommand?: string;
}

export type ExecutionStatus =
    | 'preparing'
    | 'opening'
    | 'submitted'
    | 'copied'
    | 'unavailable'
    | 'failed';

export interface ExecutionResult {
    status: ExecutionStatus;
    message: string;
    ide: string;
    providerId?: string;
    providerLabel?: string;
    agentId: string;
}

export interface AgentCacheData {
    schemaVersion?: number | string;
    resolvedMode?: 'manifest' | 'legacy-manifest' | 'directory';
    resolvedBranch?: string;
    resolvedLocation?: string;
    manifest?: CentralAgentManifest;
    agents: AgentDefinition[];
    sourceUrl: string;
    lastRefreshedAt: string;
}
