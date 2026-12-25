import * as path from 'path';
import {
    AgentDefinition,
    AgentSupportingFile,
    CentralAgentManifest
} from '../core/agent/AgentDefinition';
import { AgentLoader } from '../core/agent/AgentLoader';
import { AgentStorageService } from './AgentStorageService';

export class MissingReferenceError extends Error {
    public readonly missingPaths: string[];

    constructor(agentName: string, missingPaths: string[]) {
        super(
            `Missing required file(s) declared in agents.json for "${agentName}": ${missingPaths.join(', ')}. Please click Refresh to re-sync agent files from GitHub.`
        );
        this.name = 'MissingReferenceError';
        this.missingPaths = missingPaths;
    }
}

export interface PromptRuntimeContext {
    agentsDir: string;
    manifestPath: string;
    manifest?: CentralAgentManifest;
}

export class PromptBuilder {
    /**
     * Builds the complete prompt strictly from `<EXTENSION_ROOT>/agents/agents.json`
     * (when synced in `storageService`) and injects the actual dynamically resolved
     * absolute `AI_AGENT_HUB_AGENTS_DIR` path so the IDE chat never searches Downloads
     * or asks the user for the extension directory.
     *
     * Does NOT scan prompt text to infer or load file dependencies.
     * Loads ONLY the configured `promptPath` and declared `supportingFiles`.
     */
    public static async buildWithReferences(
        agent: AgentDefinition,
        storageService?: AgentStorageService
    ): Promise<string> {
        let runtimeContext: PromptRuntimeContext | undefined;
        let resolvedAgent: AgentDefinition = agent;

        if (storageService) {
            const agentsDir = storageService.getManagedAgentsRoot();
            const manifestPath = storageService.getManifestPath();
            const hasManifest = await storageService.hasSyncedManifest();

            if (hasManifest) {
                // Strict manifest-driven validation & loading from `<EXTENSION_ROOT>/agents/`
                try {
                    const loaded = await storageService.loadManifestAgent(agent.id);
                    runtimeContext = {
                        agentsDir: loaded.agentsDir,
                        manifestPath: loaded.manifestPath,
                        manifest: loaded.manifest
                    };
                    resolvedAgent = loaded.agent;
                } catch (err: any) {
                    throw new MissingReferenceError(agent.name, [err?.message || String(err)]);
                }
            } else if (agent.promptPath && agent.promptPath.trim()) {
                // Agent originated from a manifest, so `<EXTENSION_ROOT>/agents/agents.json` is required
                throw new MissingReferenceError(agent.name, [
                    `Missing agent manifest file: "${manifestPath}"`
                ]);
            } else {
                // Backward-compatible local bundled agent without central agents.json
                runtimeContext = { agentsDir, manifestPath };
                resolvedAgent = await PromptBuilder.loadLegacyOrInMemory(agent, storageService);
            }
        } else {
            resolvedAgent = await PromptBuilder.loadLegacyOrInMemory(agent);
        }

        // Replace literal `<EXTENSION_ROOT>/agents` / `<EXTENSION_ROOT>` tokens in rendered
        // instructions with the actual resolved absolute path (text substitution only —
        // does NOT infer or load any file dependencies from prompt text).
        let finalInstructions = resolvedAgent.instructions || '';
        if (runtimeContext) {
            const normalizedAgentsDir = runtimeContext.agentsDir;
            const extensionRoot = path.dirname(normalizedAgentsDir);
            finalInstructions = finalInstructions
                .replace(/<EXTENSION_ROOT>[/\\]agents/g, normalizedAgentsDir)
                .replace(/<EXTENSION_ROOT>/g, extensionRoot);
        }

        return PromptBuilder.build(
            { ...resolvedAgent, instructions: finalInstructions },
            runtimeContext
        );
    }

    private static async loadLegacyOrInMemory(
        agent: AgentDefinition,
        storageService?: AgentStorageService
    ): Promise<AgentDefinition> {
        const missingPaths: string[] = [];
        let mainInstructions = agent.instructions || '';

        if (agent.promptPath && agent.promptPath.trim()) {
            const rawPromptPath = agent.promptPath.trim();
            if (!AgentLoader.isSafeRelativePath(rawPromptPath)) {
                throw new MissingReferenceError(agent.name, [`${rawPromptPath} (invalid/unsafe path)`]);
            }
            if (!mainInstructions.trim()) {
                missingPaths.push(path.posix.normalize(rawPromptPath));
            }
        } else if (storageService) {
            const fromDisk = await storageService.readAgentPrompt(agent);
            if (fromDisk && fromDisk.trim()) {
                mainInstructions = fromDisk;
            }
        }

        const inMemorySupportMap = new Map<string, string>();
        if (Array.isArray(agent.supportingFiles)) {
            for (const sf of agent.supportingFiles) {
                if (sf && typeof sf.path === 'string' && typeof sf.content === 'string') {
                    inMemorySupportMap.set(path.posix.normalize(sf.path.replace(/^\/+/, '')), sf.content);
                }
            }
        }

        const declaredPaths: string[] = Array.isArray(agent.declaredSupportingFiles)
            ? agent.declaredSupportingFiles
            : Array.from(inMemorySupportMap.keys());

        const seenPaths = new Set<string>();
        const resolvedFiles: AgentSupportingFile[] = [];

        for (const rawRel of declaredPaths) {
            if (!AgentLoader.isSafeRelativePath(rawRel)) {
                missingPaths.push(`${rawRel} (invalid/unsafe path)`);
                continue;
            }
            const normalizedRel = path.posix.normalize(rawRel.trim());
            if (seenPaths.has(normalizedRel)) {
                continue;
            }
            seenPaths.add(normalizedRel);

            let content: string | undefined;
            if (storageService) {
                try {
                    content = await storageService.readManagedFile(normalizedRel);
                } catch {
                    // Check in-memory map below
                }
            }
            if (content === undefined) {
                content = inMemorySupportMap.get(normalizedRel);
            }
            if (content === undefined || !content.trim()) {
                missingPaths.push(normalizedRel);
            } else {
                resolvedFiles.push({ path: normalizedRel, content });
            }
        }

        if (missingPaths.length > 0) {
            throw new MissingReferenceError(agent.name, missingPaths);
        }

        return {
            ...agent,
            instructions: mainInstructions,
            supportingFiles: resolvedFiles
        };
    }

    /**
     * Synchronous prompt builder combining runtime path context, manifest directory,
     * complete Markdown instructions, and declared supportingFiles without truncation.
     */
    public static build(
        agent: AgentDefinition,
        runtimeContext?: PromptRuntimeContext
    ): string {
        const sections: string[] = [];

        sections.push(`# Agent: ${agent.name} (v${agent.version})`);
        if (agent.description && agent.description.trim()) {
            sections.push(agent.description.trim());
        }

        const metaParts: string[] = [];
        if (agent.category) {
            metaParts.push(`Category: ${agent.category}`);
        }
        if (agent.tags && agent.tags.length > 0) {
            metaParts.push(`Tags: ${agent.tags.join(', ')}`);
        }
        if (agent.promptPath) {
            metaParts.push(`Source: ${agent.promptPath}`);
        } else if (agent.filename) {
            metaParts.push(`Source: ${agent.filename}`);
        }
        if (metaParts.length > 0) {
            sections.push(metaParts.join(' | '));
        }

        // Inject dynamically resolved installed extension agents directory
        if (runtimeContext) {
            const contextLines = [
                '## Extension Runtime Context',
                '',
                `AI_AGENT_HUB_AGENTS_DIR: ${runtimeContext.agentsDir}`,
                `AGENT_HUB_AGENTS_DIR: ${runtimeContext.agentsDir}`,
                `MANIFEST_PATH: ${runtimeContext.manifestPath}`,
                '',
                'Use the resolved directory above whenever reading manifest-listed agent files.',
                'Do NOT ask the user for `AGENT_HUB_AGENTS_DIR` or where the extension is installed.',
                'Do NOT search the `Downloads` folder or unrelated directories for `agents.json`, prompts, or templates.'
            ];

            if (runtimeContext.manifest && Array.isArray(runtimeContext.manifest.agents)) {
                const enabledEntries = runtimeContext.manifest.agents.filter(
                    e => e && e.enabled !== false && e.id && e.promptPath
                );
                if (enabledEntries.length > 0) {
                    contextLines.push('', '### Available Agents in agents.json');
                    for (const entry of enabledEntries) {
                        const absPrompt = path.resolve(
                            runtimeContext.agentsDir,
                            ...path.posix.normalize(entry.promptPath).split('/')
                        );
                        const supportList = Array.isArray(entry.supportingFiles) && entry.supportingFiles.length > 0
                            ? entry.supportingFiles
                                .map(sf => (typeof sf === 'string' ? sf : sf?.path))
                                .filter((p): p is string => Boolean(p && AgentLoader.isSafeRelativePath(p)))
                                .map(p => path.resolve(runtimeContext.agentsDir, ...path.posix.normalize(p).split('/')))
                            : [];
                        const supportText = supportList.length > 0
                            ? ` | supportingFiles: ${supportList.join(', ')}`
                            : ' | supportingFiles: []';
                        contextLines.push(`- **${entry.name}** (\`${entry.id}\`): \`${absPrompt}\`${supportText}`);
                    }
                }
            }

            sections.push(contextLines.join('\n'));
        }

        const instructions = agent.instructions ? agent.instructions.trim() : '';
        if (instructions) {
            sections.push(`## Instructions\n\n${instructions}`);
        }

        if (Array.isArray(agent.supportingFiles) && agent.supportingFiles.length > 0) {
            const fileBlocks = agent.supportingFiles
                .filter(f => f && typeof f.content === 'string' && f.content.trim().length > 0)
                .map(f => {
                    const displayPath = runtimeContext
                        ? path.resolve(runtimeContext.agentsDir, ...path.posix.normalize(f.path).split('/'))
                        : f.path;
                    return `### Supporting File: ${f.path}\nResolved Path: ${displayPath}\n\n${f.content.trim()}`;
                });

            if (fileBlocks.length > 0) {
                sections.push(`## Supporting Templates & Files\n\n${fileBlocks.join('\n\n---\n\n')}`);
            }
        }

        sections.push(
            '## Task\n\nPlease follow the complete instructions above and execute the task using the current workspace context and any relevant requirement documents.'
        );

        return sections.join('\n\n');
    }
}
