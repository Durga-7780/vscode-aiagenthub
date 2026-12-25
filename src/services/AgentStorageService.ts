import * as fs from 'fs';
import * as path from 'path';
import {
    AgentDefinition,
    AgentSupportingFile,
    CentralAgentManifest,
    ManifestAgentEntry
} from '../core/agent/AgentDefinition';
import { AgentLoader } from '../core/agent/AgentLoader';
import { GitHubFetchResult } from './GitHubAgentService';
import { Logger } from './Logger';

export interface ValidatedManifestAgent {
    agentsDir: string;
    manifestPath: string;
    manifest: CentralAgentManifest;
    entry: ManifestAgentEntry;
    agent: AgentDefinition;
}

export interface SyncResult {
    managedRoot: string;
    writtenFiles: number;
    removedStaleFiles: number;
}

interface SyncManifestState {
    managedFiles: string[];
    updatedAt: string;
}

/**
 * Manages downloaded GitHub agent prompts and supporting reference files directly
 * inside `<EXTENSION_ROOT>/agents/` (resolved via `context.extensionUri`).
 *
 * Uses a staging directory, writability probe, tracked-file reconciliation, and
 * backup/rollback so:
 *  - partial or failed syncs never corrupt active agent files,
 *  - read-only extension roots fail loudly with a clear error, and
 *  - unrelated extension files (or untracked local files) are never deleted.
 *
 * Never uses `globalStorageUri` as a storage destination or silent fallback.
 */
export class AgentStorageService {
    private static readonly SYNC_STATE_FILE = '.ai-agent-hub-sync.json';
    private readonly extensionRoot: string;
    private readonly managedAgentsRoot: string;

    constructor(extensionRootFsPath: string) {
        this.extensionRoot = path.resolve(extensionRootFsPath);
        this.managedAgentsRoot = path.join(this.extensionRoot, 'agents');
    }

    public getExtensionRoot(): string {
        return this.extensionRoot;
    }

    public getManagedAgentsRoot(): string {
        return this.managedAgentsRoot;
    }

    /**
     * Ensures `<EXTENSION_ROOT>/agents/` exists and verifies write access.
     * Throws a clear, user-actionable error if the extension directory is read-only.
     */
    public async ensureInitialized(): Promise<void> {
        try {
            await fs.promises.mkdir(this.managedAgentsRoot, { recursive: true });
        } catch (err: any) {
            throw this.createNotWritableError(err);
        }
        await this.assertWritable();
    }

    /**
     * Verifies `<EXTENSION_ROOT>/agents/` is actually writable by creating and removing
     * a temporary probe file (more reliable than `fs.access(W_OK)` on Windows).
     */
    public async assertWritable(): Promise<void> {
        await fs.promises.mkdir(this.managedAgentsRoot, { recursive: true }).catch((err: any) => {
            throw this.createNotWritableError(err);
        });
        const probePath = path.join(this.managedAgentsRoot, `.write-probe-${Date.now()}-${Math.floor(Math.random() * 100000)}`);
        try {
            await fs.promises.writeFile(probePath, 'ok', 'utf8');
            await fs.promises.unlink(probePath);
        } catch (err: any) {
            await fs.promises.unlink(probePath).catch(() => undefined);
            throw this.createNotWritableError(err);
        }
    }

    /**
     * Checks whether `<EXTENSION_ROOT>/agents/agents.json` exists and is readable.
     */
    public async hasSyncedManifest(): Promise<boolean> {
        try {
            await fs.promises.access(path.join(this.managedAgentsRoot, 'agents.json'), fs.constants.R_OK);
            return true;
        } catch {
            return false;
        }
    }

    public getManifestPath(): string {
        return path.join(this.managedAgentsRoot, 'agents.json');
    }

    /**
     * Validates `<EXTENSION_ROOT>/agents/` and `<EXTENSION_ROOT>/agents/agents.json`.
     * Throws a clear error containing the exact missing/invalid path if validation fails.
     * Never searches alternate directories or silently substitutes files.
     */
    public async validateAgentsDirectory(): Promise<{
        agentsDir: string;
        manifestPath: string;
        manifest: CentralAgentManifest;
    }> {
        const agentsDir = this.managedAgentsRoot;
        const manifestPath = this.getManifestPath();

        try {
            const stat = await fs.promises.stat(agentsDir);
            if (!stat.isDirectory()) {
                throw new Error(`Extension agents path is not a directory: "${agentsDir}"`);
            }
        } catch (err: any) {
            if (err?.code === 'ENOENT') {
                throw new Error(
                    `Extension agents directory is missing: "${agentsDir}". Click Refresh to download agent files from GitHub.`
                );
            }
            throw err;
        }

        let rawText: string;
        try {
            rawText = await fs.promises.readFile(manifestPath, 'utf8');
        } catch (err: any) {
            if (err?.code === 'ENOENT') {
                throw new Error(
                    `Missing agent manifest file: "${manifestPath}". Click Refresh to download agents.json from GitHub.`
                );
            }
            throw new Error(`Cannot read agent manifest "${manifestPath}": ${err?.message || String(err)}`);
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(rawText);
        } catch (err: any) {
            throw new Error(`Invalid JSON in agent manifest "${manifestPath}": ${err?.message || String(err)}`);
        }

        const manifest = AgentLoader.validateCentralManifest(parsed);
        return { agentsDir, manifestPath, manifest };
    }

    /**
     * Uses `<EXTENSION_ROOT>/agents/agents.json` as the single source of truth to
     * validate and load a requested agent by ID, reading ONLY its configured
     * `promptPath` and declared `supportingFiles`.
     */
    public async loadManifestAgent(agentId: string): Promise<ValidatedManifestAgent> {
        const { agentsDir, manifestPath, manifest } = await this.validateAgentsDirectory();

        const index = manifest.agents.findIndex(
            item => item && typeof item === 'object' && item.id === agentId
        );
        if (index === -1) {
            throw new Error(
                `Agent "${agentId}" was not found in manifest "${manifestPath}". Click Refresh to sync agents from GitHub.`
            );
        }

        const entry = AgentLoader.validateManifestEntry(manifest.agents[index], index);
        if (entry.enabled === false) {
            throw new Error(`Agent "${agentId}" is disabled in "${manifestPath}".`);
        }

        const promptAbsPath = this.resolveSafePath(entry.promptPath);
        let instructions: string;
        try {
            instructions = await fs.promises.readFile(promptAbsPath, 'utf8');
        } catch (err: any) {
            if (err?.code === 'ENOENT') {
                throw new Error(
                    `Missing agent prompt file for "${entry.name}" (${entry.id}): "${promptAbsPath}". Click Refresh to re-sync from GitHub.`
                );
            }
            throw new Error(
                `Cannot read agent prompt file "${promptAbsPath}": ${err?.message || String(err)}`
            );
        }

        if (!instructions || !instructions.trim()) {
            throw new Error(`Agent prompt file is empty for "${entry.name}" (${entry.id}): "${promptAbsPath}".`);
        }

        const declaredSupportingFiles: string[] = [];
        const supportingFiles: AgentSupportingFile[] = [];

        if (Array.isArray(entry.supportingFiles)) {
            for (const sf of entry.supportingFiles) {
                const rawRelPath = typeof sf === 'string'
                    ? sf
                    : (sf && typeof sf === 'object' ? sf.path : '');

                if (typeof rawRelPath !== 'string' || !rawRelPath.trim()) {
                    throw new Error(`Agent "${entry.id}" has an empty supportingFiles entry in "${manifestPath}".`);
                }

                const cleanRel = path.posix.normalize(rawRelPath.trim());
                declaredSupportingFiles.push(cleanRel);

                const sfAbsPath = this.resolveSafePath(cleanRel);
                let sfContent: string;
                try {
                    sfContent = await fs.promises.readFile(sfAbsPath, 'utf8');
                } catch (err: any) {
                    if (err?.code === 'ENOENT') {
                        throw new Error(
                            `Missing supporting file declared in agents.json for "${entry.name}" (${entry.id}): "${sfAbsPath}". Click Refresh to re-sync from GitHub.`
                        );
                    }
                    throw new Error(
                        `Cannot read supporting file "${sfAbsPath}": ${err?.message || String(err)}`
                    );
                }

                if (!sfContent || !sfContent.trim()) {
                    throw new Error(
                        `Supporting file is empty for "${entry.name}" (${entry.id}): "${sfAbsPath}".`
                    );
                }

                supportingFiles.push({ path: cleanRel, content: sfContent });
            }
        }

        const agent: AgentDefinition = {
            id: entry.id,
            name: entry.name,
            filename: entry.filename,
            promptPath: path.posix.normalize(entry.promptPath),
            tooltip: entry.tooltip,
            description: entry.description || '',
            category: entry.category,
            version: entry.version || '1.0.0',
            tags: entry.tags,
            enabled: true,
            instructions,
            declaredSupportingFiles,
            supportingFiles: supportingFiles.length > 0 ? supportingFiles : undefined,
            tools: entry.tools,
            capabilities: entry.capabilities,
            supportedAdapters: entry.supportedAdapters,
            metadata: entry.metadata
        };

        return { agentsDir, manifestPath, manifest, entry, agent };
    }

    /**
     * Safely synchronizes downloaded GitHub agent files into `<EXTENSION_ROOT>/agents/`,
     * preserving repository-relative directory structure.
     */
    public async syncFromFetchResult(result: GitHubFetchResult): Promise<SyncResult> {
        const filesToWrite = this.collectFilesToWrite(result.agents, result.manifest);
        return this.atomicSyncFiles(filesToWrite);
    }

    /**
     * Resolves a repository-relative path (or `<EXTENSION_ROOT>/agents/<rel>`) to an
     * absolute path strictly inside `<EXTENSION_ROOT>/agents/`.
     */
    public resolveSafePath(rawPath: string): string {
        const relPath = this.normalizeLogicalPath(rawPath);
        if (!AgentLoader.isSafeRelativePath(relPath)) {
            throw new Error(`Unsafe or invalid agent file path: "${rawPath}"`);
        }

        const resolved = path.resolve(this.managedAgentsRoot, ...relPath.split('/'));
        const rootWithSep = this.managedAgentsRoot.endsWith(path.sep)
            ? this.managedAgentsRoot
            : `${this.managedAgentsRoot}${path.sep}`;

        if (resolved !== this.managedAgentsRoot && !resolved.startsWith(rootWithSep)) {
            throw new Error(`Path escapes extension agents directory: "${rawPath}"`);
        }

        return resolved;
    }

    public normalizeLogicalPath(rawPath: string): string {
        let cleaned = (rawPath || '').trim();
        const prefix = '<EXTENSION_ROOT>/agents/';
        if (cleaned.startsWith(prefix)) {
            cleaned = cleaned.substring(prefix.length);
        }
        return cleaned.replace(/^\/+/, '');
    }

    public async readManagedFile(rawPath: string): Promise<string> {
        const absPath = this.resolveSafePath(rawPath);
        try {
            return await fs.promises.readFile(absPath, 'utf8');
        } catch (err: any) {
            if (err?.code === 'ENOENT') {
                throw new Error(`Missing agent file in "${this.managedAgentsRoot}": "${this.normalizeLogicalPath(rawPath)}"`);
            }
            throw new Error(`Failed reading agent file "${this.normalizeLogicalPath(rawPath)}": ${err?.message || String(err)}`);
        }
    }

    public async readAgentPrompt(agent: AgentDefinition): Promise<string | undefined> {
        const candidateRel = this.getAgentPromptStoragePath(agent);
        if (!candidateRel) {
            return undefined;
        }
        try {
            return await this.readManagedFile(candidateRel);
        } catch {
            return undefined;
        }
    }

    private createNotWritableError(err: any): Error {
        const detail = err?.code || err?.message || String(err);
        return new Error(
            `Extension agents directory is not writable ("${this.managedAgentsRoot}"): ${detail}. Check folder permissions for the installed extension root. Files were not stored in any alternate location.`
        );
    }

    private getAgentPromptStoragePath(agent: AgentDefinition): string | undefined {
        if (agent.promptPath && AgentLoader.isSafeRelativePath(agent.promptPath)) {
            return path.posix.normalize(agent.promptPath);
        }
        if (agent.path && agent.skillFile) {
            const combined = path.posix.join(agent.path, agent.skillFile);
            if (AgentLoader.isSafeRelativePath(combined)) {
                return combined;
            }
        }
        return undefined;
    }

    private collectFilesToWrite(
        agents: AgentDefinition[],
        manifest: unknown
    ): Map<string, string> {
        const files = new Map<string, string>();

        if (manifest) {
            files.set('agents.json', JSON.stringify(manifest, null, 2));
        } else {
            files.set(
                'agents.json',
                JSON.stringify(
                    {
                        schemaVersion: '1.0',
                        agents: agents.map(a => ({
                            id: a.id,
                            name: a.name,
                            filename: a.filename,
                            promptPath: this.getAgentPromptStoragePath(a) || `prompts/${a.id}.md`,
                            tooltip: a.tooltip,
                            description: a.description,
                            category: a.category,
                            version: a.version,
                            tags: a.tags,
                            enabled: a.enabled !== false,
                            supportingFiles: (a.supportingFiles || []).map(sf => sf.path)
                        }))
                    },
                    null,
                    2
                )
            );
        }

        for (const agent of agents) {
            const promptRel = this.getAgentPromptStoragePath(agent) || `prompts/${agent.id}.md`;
            if (agent.instructions && AgentLoader.isSafeRelativePath(promptRel)) {
                files.set(path.posix.normalize(promptRel), agent.instructions);
            }

            if (Array.isArray(agent.supportingFiles)) {
                for (const sf of agent.supportingFiles as AgentSupportingFile[]) {
                    if (!sf || typeof sf.content !== 'string' || !AgentLoader.isSafeRelativePath(sf.path)) {
                        continue;
                    }
                    files.set(path.posix.normalize(sf.path), sf.content);
                }
            }
        }

        return files;
    }

    private async readPreviousSyncState(): Promise<string[]> {
        const statePath = path.join(this.managedAgentsRoot, AgentStorageService.SYNC_STATE_FILE);
        try {
            const raw = await fs.promises.readFile(statePath, 'utf8');
            const parsed = JSON.parse(raw) as Partial<SyncManifestState>;
            if (Array.isArray(parsed.managedFiles)) {
                return parsed.managedFiles.filter(f => typeof f === 'string' && AgentLoader.isSafeRelativePath(f));
            }
        } catch {
            // Missing or invalid previous sync state — only overwrite incoming paths
        }
        return [];
    }

    /**
     * Staging + per-file backup/rollback inside `<EXTENSION_ROOT>/agents/`.
     * Only touches incoming files and previously-synced obsolete files;
     * never deletes unrelated extension files or user-created content.
     */
    private async atomicSyncFiles(filesToWrite: Map<string, string>): Promise<SyncResult> {
        await this.ensureInitialized();

        const stamp = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
        const stagingDir = path.join(this.managedAgentsRoot, `.staging-${stamp}`);
        const backupDir = path.join(this.managedAgentsRoot, `.backup-${stamp}`);
        const previousManaged = await this.readPreviousSyncState();
        const incomingKeys = new Set(filesToWrite.keys());
        const obsoleteFiles = previousManaged.filter(rel => !incomingKeys.has(rel));

        const backedUp: Array<{ rel: string; backupPath: string }> = [];
        const createdNew: string[] = [];

        try {
            // 1. Validate & write all files to staging first
            await fs.promises.mkdir(stagingDir, { recursive: true });
            const stagingWithSep = `${stagingDir}${path.sep}`;
            for (const [relPath, content] of filesToWrite.entries()) {
                if (!AgentLoader.isSafeRelativePath(relPath)) {
                    throw new Error(`Refusing to write unsafe relative path "${relPath}"`);
                }
                const stagedTarget = path.resolve(stagingDir, ...relPath.split('/'));
                if (!stagedTarget.startsWith(stagingWithSep)) {
                    throw new Error(`Staging path escaped staging root: "${relPath}"`);
                }
                await fs.promises.mkdir(path.dirname(stagedTarget), { recursive: true });
                await fs.promises.writeFile(stagedTarget, content, 'utf8');
            }

            // 2. Back up any existing files that will be overwritten or removed
            await fs.promises.mkdir(backupDir, { recursive: true });
            const affectedPaths = new Set<string>([...incomingKeys, ...obsoleteFiles]);
            for (const rel of affectedPaths) {
                const liveTarget = this.resolveSafePath(rel);
                if (await this.exists(liveTarget)) {
                    const backupPath = path.resolve(backupDir, ...rel.split('/'));
                    await fs.promises.mkdir(path.dirname(backupPath), { recursive: true });
                    await fs.promises.copyFile(liveTarget, backupPath);
                    backedUp.push({ rel, backupPath });
                } else if (incomingKeys.has(rel)) {
                    createdNew.push(rel);
                }
            }

            // 3. Move staged files into `<EXTENSION_ROOT>/agents/`
            for (const rel of filesToWrite.keys()) {
                const stagedTarget = path.resolve(stagingDir, ...rel.split('/'));
                const liveTarget = this.resolveSafePath(rel);
                await fs.promises.mkdir(path.dirname(liveTarget), { recursive: true });
                await fs.promises.copyFile(stagedTarget, liveTarget);
            }

            // 4. Remove obsolete previously-synced files only (never touch unrelated files)
            let removedStaleFiles = 0;
            for (const rel of obsoleteFiles) {
                const liveTarget = this.resolveSafePath(rel);
                if (await this.exists(liveTarget)) {
                    await fs.promises.unlink(liveTarget);
                    removedStaleFiles++;
                }
            }

            // 5. Persist sync manifest state
            const statePayload: SyncManifestState = {
                managedFiles: Array.from(incomingKeys).sort(),
                updatedAt: new Date().toISOString()
            };
            const statePath = path.join(this.managedAgentsRoot, AgentStorageService.SYNC_STATE_FILE);
            await fs.promises.writeFile(statePath, JSON.stringify(statePayload, null, 2), 'utf8');

            // 6. Clean up staging & backup
            await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
            await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);

            Logger.info(
                'AgentStorageService',
                `Synchronized ${filesToWrite.size} file(s) into "${this.managedAgentsRoot}" (removedStale=${removedStaleFiles})`
            );
            return {
                managedRoot: this.managedAgentsRoot,
                writtenFiles: filesToWrite.size,
                removedStaleFiles
            };
        } catch (err: any) {
            // Roll back any modified/created files on failure
            for (const entry of backedUp) {
                try {
                    const liveTarget = this.resolveSafePath(entry.rel);
                    await fs.promises.mkdir(path.dirname(liveTarget), { recursive: true });
                    await fs.promises.copyFile(entry.backupPath, liveTarget);
                } catch {
                    // Best-effort rollback
                }
            }
            for (const rel of createdNew) {
                try {
                    const liveTarget = this.resolveSafePath(rel);
                    await fs.promises.unlink(liveTarget);
                } catch {
                    // Best-effort cleanup
                }
            }
            await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
            await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);

            Logger.error('AgentStorageService', `Synchronization failed (rolled back): ${err?.message || String(err)}`);
            throw err;
        }
    }

    private async exists(targetPath: string): Promise<boolean> {
        try {
            await fs.promises.access(targetPath);
            return true;
        } catch {
            return false;
        }
    }
}
