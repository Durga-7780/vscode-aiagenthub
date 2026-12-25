import * as https from 'https';
import * as http from 'http';
import * as path from 'path';
import { URL } from 'url';
import {
    AgentDefinition,
    AgentSupportingFile,
    CentralAgentManifest
} from '../core/agent/AgentDefinition';
import { AgentLoader } from '../core/agent/AgentLoader';
import { Logger } from './Logger';

export interface ParsedGitHubSource {
    type: 'repo' | 'raw-manifest';
    originalUrl: string;
    owner?: string;
    repo?: string;
    branch?: string;
    basePath?: string;
    manifestUrl?: string;
    rawBaseUrl?: string;
}

export interface GitHubFetchResult {
    agents: AgentDefinition[];
    sourceUrl: string;
    schemaVersion?: number | string;
    manifest?: CentralAgentManifest;
    resolvedBranch?: string;
    resolvedMode: 'manifest' | 'legacy-manifest' | 'directory';
    resolvedLocation: string;
    disabledCount: number;
    skippedErrors: string[];
}

interface GitTreeEntry {
    path: string;
    type: 'blob' | 'tree';
}

export class GitHubAgentService {
    private static readonly REQUEST_TIMEOUT_MS = 12000;
    private static readonly MAX_REDIRECTS = 5;

    /**
     * Validates and parses a public GitHub repository URL or raw agents.json URL.
     */
    public static parseGitHubUrl(rawInput: string): ParsedGitHubSource {
        const trimmed = (rawInput || '').trim();
        if (!trimmed) {
            throw new Error('Please enter a public GitHub repository URL.');
        }

        let parsed: URL;
        try {
            parsed = new URL(trimmed);
        } catch {
            throw new Error('Invalid URL format. Example: https://github.com/owner/repository');
        }

        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            throw new Error('Only HTTP/HTTPS GitHub URLs are supported.');
        }

        const host = parsed.hostname.toLowerCase();

        // Direct raw.githubusercontent.com URL
        if (host === 'raw.githubusercontent.com') {
            const parts = parsed.pathname.split('/').filter(Boolean);
            if (parts.length < 3) {
                throw new Error('Invalid raw GitHub URL.');
            }
            const isJsonFile = parsed.pathname.toLowerCase().endsWith('.json');
            const manifestUrl = isJsonFile ? trimmed : `${trimmed.replace(/\/+$/, '')}/agents.json`;
            const rawBaseUrl = manifestUrl.substring(0, manifestUrl.lastIndexOf('/'));
            return {
                type: 'raw-manifest',
                originalUrl: trimmed,
                owner: parts[0],
                repo: parts[1],
                branch: parts[2],
                manifestUrl,
                rawBaseUrl
            };
        }

        // Standard github.com URL
        if (host === 'github.com' || host === 'www.github.com') {
            const parts = parsed.pathname.split('/').filter(Boolean);
            if (parts.length < 2) {
                throw new Error('GitHub URL must include owner and repository name (e.g. https://github.com/owner/repo).');
            }
            const owner = parts[0];
            const repo = parts[1].replace(/\.git$/i, '');

            // Handle /blob/<branch>/path/to/agents.json
            if (parts[2] === 'blob' && parts.length >= 5) {
                const branch = parts[3];
                const filePath = parts.slice(4).join('/');
                const manifestUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`;
                const rawBaseUrl = manifestUrl.substring(0, manifestUrl.lastIndexOf('/'));
                return {
                    type: 'raw-manifest',
                    originalUrl: trimmed,
                    owner,
                    repo,
                    branch,
                    manifestUrl,
                    rawBaseUrl
                };
            }

            // Handle /tree/<branch>/<optional subpath>
            let branch: string | undefined;
            let basePath = '';
            if (parts[2] === 'tree' && parts.length >= 4) {
                branch = parts[3];
                basePath = parts.slice(4).join('/');
            }

            return {
                type: 'repo',
                originalUrl: trimmed,
                owner,
                repo,
                branch,
                basePath
            };
        }

        throw new Error('URL must be a public github.com repository URL or raw.githubusercontent.com manifest URL.');
    }

    public static validateUrl(rawInput: string): string | null {
        try {
            GitHubAgentService.parseGitHubUrl(rawInput);
            return null;
        } catch (err: any) {
            return err?.message || 'Invalid GitHub URL';
        }
    }

    public async fetchAgents(sourceUrl: string): Promise<GitHubFetchResult> {
        const parsed = GitHubAgentService.parseGitHubUrl(sourceUrl);

        if (parsed.type === 'raw-manifest' && parsed.manifestUrl && parsed.rawBaseUrl) {
            const repoRootUrl = parsed.owner && parsed.repo && parsed.branch
                ? `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${parsed.branch}`
                : parsed.rawBaseUrl;
            return this.loadFromManifestUrl(
                parsed.originalUrl,
                parsed.manifestUrl,
                parsed.rawBaseUrl,
                parsed.branch,
                repoRootUrl
            );
        }

        const owner = parsed.owner!;
        const repo = parsed.repo!;
        const subPath = (parsed.basePath || '').replace(/^\/+|\/+$/g, '');
        const branchesToTry = await this.resolveBranchCandidates(owner, repo, parsed.branch);

        const attempts: string[] = [];

        for (const branch of branchesToTry) {
            const repoRootUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}`;
            const manifestCandidates = subPath
                ? [
                      {
                          manifestUrl: `${repoRootUrl}/${subPath}/agents.json`,
                          manifestBaseUrl: `${repoRootUrl}/${subPath}`,
                          repoRootUrl
                      }
                  ]
                : [
                      {
                          manifestUrl: `${repoRootUrl}/agents.json`,
                          manifestBaseUrl: repoRootUrl,
                          repoRootUrl
                      },
                      {
                          manifestUrl: `${repoRootUrl}/ai-agent-prompts/agents.json`,
                          manifestBaseUrl: `${repoRootUrl}/ai-agent-prompts`,
                          repoRootUrl
                      }
                  ];

            Logger.info(
                'GitHubAgentService',
                `Repository URL="${parsed.originalUrl}" branch="${branch}" subPath="${subPath || '/'}"`
            );

            // 1. Try central manifest candidates (root agents.json first, then ai-agent-prompts/agents.json)
            for (const candidate of manifestCandidates) {
                try {
                    Logger.info('GitHubAgentService', `Checking manifest URL="${candidate.manifestUrl}"`);
                    attempts.push(`manifest: ${candidate.manifestUrl}`);
                    return await this.loadFromManifestUrl(
                        parsed.originalUrl,
                        candidate.manifestUrl,
                        candidate.manifestBaseUrl,
                        branch,
                        candidate.repoRootUrl
                    );
                } catch (err: any) {
                    const msg = err?.message || String(err);
                    if (/rate limit/i.test(msg)) {
                        throw err;
                    }
                    if (!/404/.test(msg)) {
                        throw new Error(`Failed loading manifest "${candidate.manifestUrl}": ${msg}`);
                    }
                }
            }

            // 2. Backward-compatible fallback: discover agents/ directory tree when agents.json is absent
            const candidateDirs = this.buildAgentDirectoryCandidates(subPath);
            try {
                const treeResult = await this.discoverFromGitTree(
                    parsed.originalUrl,
                    owner,
                    repo,
                    branch,
                    candidateDirs
                );
                if (treeResult) {
                    return treeResult;
                }
                attempts.push(`directory: ${owner}/${repo}@${branch} (${candidateDirs.join(', ')})`);
            } catch (err: any) {
                const msg = err?.message || String(err);
                if (/rate limit/i.test(msg)) {
                    throw err;
                }
                attempts.push(`directory error (${owner}/${repo}@${branch}): ${msg}`);
            }
        }

        throw new Error(
            `Could not find agents.json or an agents/ directory containing valid agent.json files in ${owner}/${repo}. Checked: ${attempts.join(' | ')}`
        );
    }

    /**
     * Loads agents from a manifest URL. Separated cleanly into:
     *  - Central manifest format (schemaVersion / promptPath; no individual agent.json required)
     *  - Legacy manifest format (backward compatible)
     * Exposed publicly so automated tests can exercise the full flow against a local HTTP server.
     */
    public async loadFromManifestUrl(
        originalUrl: string,
        manifestUrl: string,
        rawBaseUrl: string,
        branch?: string,
        repoRootUrl?: string
    ): Promise<GitHubFetchResult> {
        const manifestText = await this.httpGetText(manifestUrl);
        let parsedJson: unknown;
        try {
            parsedJson = JSON.parse(manifestText);
        } catch (err: any) {
            throw new Error(`Invalid JSON in manifest (${manifestUrl}): ${err?.message || String(err)}`);
        }

        if (AgentLoader.isCentralManifest(parsedJson)) {
            return this.parseCentralManifest(parsedJson, originalUrl, manifestUrl, rawBaseUrl, branch, repoRootUrl);
        }

        return this.parseLegacyManifest(parsedJson, originalUrl, manifestUrl, rawBaseUrl, branch);
    }

    /**
     * Resolves a repository-root-relative path (e.g. "ai-agent-prompts/prompts/react-agent.md")
     * against repoRootUrl when it starts with the manifest's subfolder prefix, otherwise
     * resolves relative to rawBaseUrl (manifest directory). Never double-prefixes the subfolder.
     */
    private resolveManifestAssetUrl(
        cleanRelPath: string,
        rawBaseUrl: string,
        repoRootUrl?: string
    ): string {
        const normalizedManifestDir = rawBaseUrl.replace(/\/+$/, '');
        const normalizedRepoRoot = (repoRootUrl || rawBaseUrl).replace(/\/+$/, '');
        const encoded = this.encodePath(cleanRelPath);

        if (normalizedRepoRoot !== normalizedManifestDir && normalizedManifestDir.startsWith(`${normalizedRepoRoot}/`)) {
            const subFolder = normalizedManifestDir.substring(normalizedRepoRoot.length + 1);
            if (cleanRelPath === subFolder || cleanRelPath.startsWith(`${subFolder}/`)) {
                return `${normalizedRepoRoot}/${encoded}`;
            }
        }
        return `${normalizedManifestDir}/${encoded}`;
    }

    /**
     * New central manifest parsing path (single source of truth at agents.json or ai-agent-prompts/agents.json).
     * Does NOT require individual agent.json files.
     */
    private async parseCentralManifest(
        parsedJson: unknown,
        originalUrl: string,
        manifestUrl: string,
        rawBaseUrl: string,
        branch?: string,
        repoRootUrl?: string
    ): Promise<GitHubFetchResult> {
        const manifest = AgentLoader.validateCentralManifest(parsedJson);
        const normalizedBase = rawBaseUrl.replace(/\/+$/, '');
        const agents: AgentDefinition[] = [];
        const skippedErrors: string[] = [];
        const seenIds = new Set<string>();
        let disabledCount = 0;

        for (let i = 0; i < manifest.agents.length; i++) {
            const rawEntry = manifest.agents[i];
            let entry;
            try {
                entry = AgentLoader.validateManifestEntry(rawEntry, i);
            } catch (err: any) {
                const msg = err?.message || String(err);
                skippedErrors.push(msg);
                console.warn(`[GitHubAgentService] Skipping invalid manifest entry: ${msg}`);
                continue;
            }

            // Detect duplicate IDs across the manifest (including disabled entries to enforce uniqueness)
            if (seenIds.has(entry.id)) {
                const msg = `Duplicate agent ID "${entry.id}" at agents[${i}].`;
                skippedErrors.push(msg);
                console.warn(`[GitHubAgentService] ${msg}`);
                continue;
            }
            seenIds.add(entry.id);

            // Hide disabled agents without fetching their files
            if (entry.enabled === false) {
                disabledCount++;
                continue;
            }

            try {
                const cleanPromptPath = path.posix.normalize(entry.promptPath);
                const promptUrl = this.resolveManifestAssetUrl(cleanPromptPath, normalizedBase, repoRootUrl);
                Logger.info(
                    'GitHubAgentService',
                    `Agent "${entry.id}" | repo="${originalUrl}" | branch="${branch || 'unknown'}" | manifest="${manifestUrl}" | promptPath="${entry.promptPath}" | finalUrl="${promptUrl}"`
                );
                let instructions: string;
                try {
                    instructions = await this.httpGetText(promptUrl);
                } catch (promptErr: any) {
                    throw new Error(
                        `Missing or unreadable prompt file "${cleanPromptPath}" for agent "${entry.id}": ${promptErr?.message || String(promptErr)}`
                    );
                }

                if (!instructions || !instructions.trim()) {
                    throw new Error(`Prompt file "${cleanPromptPath}" for agent "${entry.id}" is empty.`);
                }

                // Fetch optional supportingFiles using repository-relative paths.
                // `agents.json` is the single source of truth for file dependencies.
                const declaredSupportingFiles: string[] = [];
                const supportingFiles: AgentSupportingFile[] = [];
                if (Array.isArray(entry.supportingFiles)) {
                    for (const sf of entry.supportingFiles) {
                        const rawRelPath = typeof sf === 'string'
                            ? sf
                            : (sf && typeof sf === 'object' ? sf.path : '');

                        if (typeof rawRelPath === 'string' && rawRelPath.trim()) {
                            declaredSupportingFiles.push(rawRelPath.trim());
                        }

                        if (!AgentLoader.isSafeRelativePath(rawRelPath)) {
                            const sfErr = `Agent "${entry.id}": rejected unsafe or invalid supporting file path "${String(rawRelPath)}".`;
                            skippedErrors.push(sfErr);
                            console.warn(`[GitHubAgentService] ${sfErr}`);
                            continue;
                        }

                        const cleanRel = path.posix.normalize(rawRelPath.trim());
                        const sfUrl = this.resolveManifestAssetUrl(cleanRel, normalizedBase, repoRootUrl);
                        Logger.info(
                            'GitHubAgentService',
                            `Supporting file for "${entry.id}" | path="${rawRelPath}" | finalUrl="${sfUrl}"`
                        );
                        try {
                            const content = await this.httpGetText(sfUrl);
                            supportingFiles.push({ path: cleanRel, content });
                        } catch (sfFetchErr: any) {
                            const sfErr = `Agent "${entry.id}": could not load supporting file "${cleanRel}": ${sfFetchErr?.message || String(sfFetchErr)}`;
                            skippedErrors.push(sfErr);
                            console.warn(`[GitHubAgentService] ${sfErr}`);
                        }
                    }
                }

                const agentDef: AgentDefinition = {
                    id: entry.id,
                    name: entry.name,
                    filename: entry.filename,
                    promptPath: cleanPromptPath,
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

                AgentLoader.validate(agentDef);
                agents.push(agentDef);
            } catch (err: any) {
                const msg = err?.message || String(err);
                skippedErrors.push(msg);
                console.warn(`[GitHubAgentService] Skipping agent "${entry.id}": ${msg}`);
            }
        }

        return {
            agents,
            sourceUrl: originalUrl,
            schemaVersion: manifest.schemaVersion,
            manifest,
            resolvedBranch: branch,
            resolvedMode: 'manifest',
            resolvedLocation: manifestUrl,
            disabledCount,
            skippedErrors
        };
    }

    /**
     * Separate backward-compatible parser for legacy array/object manifests
     * that do not declare schemaVersion or promptPath.
     */
    private async parseLegacyManifest(
        manifestJson: any,
        originalUrl: string,
        manifestUrl: string,
        rawBaseUrl: string,
        branch?: string
    ): Promise<GitHubFetchResult> {
        let rawEntries: any[];
        if (Array.isArray(manifestJson)) {
            rawEntries = manifestJson;
        } else if (manifestJson && Array.isArray(manifestJson.agents)) {
            rawEntries = manifestJson.agents;
        } else {
            throw new Error(`Manifest (${manifestUrl}) must be a JSON object with "schemaVersion" and "agents" array (or a legacy array).`);
        }

        const agents: AgentDefinition[] = [];
        const skippedErrors: string[] = [];
        const seenIds = new Set<string>();

        for (let i = 0; i < rawEntries.length; i++) {
            const entry = rawEntries[i];
            try {
                const hydrated = await this.hydrateLegacyAgentEntry(entry, rawBaseUrl);
                if (seenIds.has(hydrated.id)) {
                    throw new Error(`Duplicate agent ID "${hydrated.id}".`);
                }
                seenIds.add(hydrated.id);
                AgentLoader.validate(hydrated);
                agents.push(hydrated);
            } catch (err: any) {
                const label = (entry && (entry.id || entry.name)) || `entry[${i}]`;
                const msg = `${label}: ${err?.message || String(err)}`;
                skippedErrors.push(msg);
                console.warn(`[GitHubAgentService] Skipping invalid legacy agent ${msg}`);
            }
        }

        return {
            agents,
            sourceUrl: originalUrl,
            resolvedBranch: branch,
            resolvedMode: 'legacy-manifest',
            resolvedLocation: manifestUrl,
            disabledCount: 0,
            skippedErrors
        };
    }

    private buildAgentDirectoryCandidates(subPath: string): string[] {
        if (!subPath) {
            return ['agents'];
        }
        const normalized = subPath.replace(/^\/+|\/+$/g, '');
        if (normalized === 'agents' || normalized.endsWith('/agents')) {
            return [normalized];
        }
        return [`${normalized}/agents`, normalized];
    }

    private async resolveBranchCandidates(
        owner: string,
        repo: string,
        explicitBranch?: string
    ): Promise<string[]> {
        if (explicitBranch) {
            return [explicitBranch];
        }

        const candidates: string[] = [];
        try {
            const apiText = await this.httpGetText(`https://api.github.com/repos/${owner}/${repo}`);
            const repoInfo = JSON.parse(apiText);
            if (repoInfo && typeof repoInfo.default_branch === 'string' && repoInfo.default_branch.trim()) {
                candidates.push(repoInfo.default_branch.trim());
            }
        } catch (err: any) {
            console.warn(`[GitHubAgentService] Could not detect default branch for ${owner}/${repo}:`, err?.message);
        }

        for (const fallback of ['main', 'master']) {
            if (!candidates.includes(fallback)) {
                candidates.push(fallback);
            }
        }

        return candidates;
    }

    /**
     * Backward-compatible directory discovery for repositories without agents.json.
     */
    private async discoverFromGitTree(
        originalUrl: string,
        owner: string,
        repo: string,
        branch: string,
        candidateDirs: string[]
    ): Promise<GitHubFetchResult | null> {
        const treeUrl = `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
        const treeText = await this.httpGetText(treeUrl);
        let treeJson: any;
        try {
            treeJson = JSON.parse(treeText);
        } catch (err: any) {
            throw new Error(`Invalid JSON from GitHub tree API (${treeUrl}): ${err?.message || String(err)}`);
        }

        if (!treeJson || !Array.isArray(treeJson.tree)) {
            throw new Error(`Unexpected response from GitHub tree API (${treeUrl}).`);
        }

        const blobs = new Set<string>();
        for (const item of treeJson.tree as GitTreeEntry[]) {
            if (item && item.type === 'blob' && typeof item.path === 'string') {
                blobs.add(item.path);
            }
        }

        const rawRepoRoot = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}`;

        for (const dir of candidateDirs) {
            const prefix = `${dir}/`;
            const agentJsonPaths = Array.from(blobs)
                .filter(p => p.startsWith(prefix) && p.endsWith('/agent.json'))
                .sort();

            if (agentJsonPaths.length === 0) {
                continue;
            }

            const agents: AgentDefinition[] = [];
            const skippedErrors: string[] = [];
            const seenIds = new Set<string>();

            for (const agentJsonRel of agentJsonPaths) {
                const agentDir = agentJsonRel.substring(0, agentJsonRel.lastIndexOf('/'));
                try {
                    const agentJsonUrl = `${rawRepoRoot}/${this.encodePath(agentJsonRel)}`;
                    const agentJsonText = await this.httpGetText(agentJsonUrl);
                    let agentDef: AgentDefinition;
                    try {
                        agentDef = JSON.parse(agentJsonText) as AgentDefinition;
                    } catch (parseErr: any) {
                        throw new Error(`Invalid JSON in ${agentJsonRel}: ${parseErr?.message || String(parseErr)}`);
                    }

                    agentDef.path = agentDir;
                    agentDef.agentJson = agentJsonRel;

                    const skillCandidates = this.getSkillCandidates(agentDef, agentDir, blobs);
                    for (const skillRel of skillCandidates) {
                        const skillUrl = `${rawRepoRoot}/${this.encodePath(skillRel)}`;
                        try {
                            agentDef.instructions = await this.httpGetText(skillUrl);
                            agentDef.skillFile = skillRel.substring(agentDir.length + 1);
                            break;
                        } catch (skillErr: any) {
                            if (agentDef.skillFile && skillRel === this.joinUrlPath(agentDir, agentDef.skillFile)) {
                                throw new Error(`Missing referenced skill file "${skillRel}": ${skillErr?.message || String(skillErr)}`);
                            }
                        }
                    }

                    const templatePaths = this.getTemplatePaths(agentDef, agentDir, blobs);
                    const supportingFiles: AgentSupportingFile[] = [];
                    for (const tplRel of templatePaths) {
                        const tplUrl = `${rawRepoRoot}/${this.encodePath(tplRel)}`;
                        try {
                            const content = await this.httpGetText(tplUrl);
                            const relName = tplRel.startsWith(`${agentDir}/`)
                                ? tplRel.substring(agentDir.length + 1)
                                : tplRel;
                            supportingFiles.push({ path: relName, content });
                        } catch (tplErr: any) {
                            console.warn(`[GitHubAgentService] Could not load template "${tplRel}":`, tplErr?.message);
                        }
                    }
                    if (supportingFiles.length > 0) {
                        agentDef.supportingFiles = supportingFiles;
                    }

                    if (!agentDef.version) {
                        agentDef.version = '1.0.0';
                    }

                    AgentLoader.validate(agentDef);
                    if (seenIds.has(agentDef.id)) {
                        throw new Error(`Duplicate agent ID "${agentDef.id}".`);
                    }
                    seenIds.add(agentDef.id);
                    agents.push(agentDef);
                } catch (err: any) {
                    const msg = `${agentJsonRel}: ${err?.message || String(err)}`;
                    skippedErrors.push(msg);
                    console.warn(`[GitHubAgentService] Skipping invalid agent ${msg}`);
                }
            }

            return {
                agents,
                sourceUrl: originalUrl,
                resolvedBranch: branch,
                resolvedMode: 'directory',
                resolvedLocation: `${owner}/${repo}@${branch}/${dir}/`,
                disabledCount: 0,
                skippedErrors
            };
        }

        return null;
    }

    private getSkillCandidates(agentDef: AgentDefinition, agentDir: string, blobs: Set<string>): string[] {
        const candidates: string[] = [];
        if (agentDef.skillFile && typeof agentDef.skillFile === 'string' && agentDef.skillFile.trim()) {
            const explicit = this.resolveRelativeAssetPath(agentDir, agentDef.skillFile.trim());
            candidates.push(explicit);
        } else {
            const instr = (agentDef.instructions || '').trim();
            const isMissingOrPlaceholder = !instr || /^placeholder\b/i.test(instr);
            if (isMissingOrPlaceholder) {
                for (const name of ['SKILL.md', 'skill.md']) {
                    const candidate = this.joinUrlPath(agentDir, name);
                    if (blobs.has(candidate)) {
                        candidates.push(candidate);
                    }
                }
            }
        }
        return candidates;
    }

    private getTemplatePaths(agentDef: AgentDefinition, agentDir: string, blobs: Set<string>): string[] {
        const set = new Set<string>();
        if (Array.isArray(agentDef.templates)) {
            for (const tpl of agentDef.templates) {
                if (typeof tpl === 'string' && tpl.trim() && AgentLoader.isSafeRelativePath(tpl.trim())) {
                    set.add(this.resolveRelativeAssetPath(agentDir, tpl.trim()));
                }
            }
        }
        const templatesPrefix = `${agentDir}/templates/`;
        for (const blobPath of blobs) {
            if (blobPath.startsWith(templatesPrefix)) {
                set.add(blobPath);
            }
        }
        return Array.from(set).sort();
    }

    private async hydrateLegacyAgentEntry(entry: any, rawBaseUrl: string): Promise<AgentDefinition> {
        if (!entry || typeof entry !== 'object') {
            throw new Error('Agent entry must be an object');
        }

        let agentDef: AgentDefinition = { ...entry };
        const agentDir = this.determineAgentDir(agentDef);

        const shouldFetchAgentJson = Boolean(agentDef.agentJson) ||
            (Boolean(agentDir) && (!agentDef.name || !agentDef.version || (!agentDef.instructions && !agentDef.skillFile)));

        if (shouldFetchAgentJson) {
            const agentJsonRel = agentDef.agentJson
                ? this.joinUrlPath(agentDef.agentJson)
                : this.joinUrlPath(agentDir!, 'agent.json');
            if (!AgentLoader.isSafeRelativePath(agentJsonRel)) {
                throw new Error(`Unsafe agentJson path "${agentJsonRel}".`);
            }
            const agentJsonUrl = `${rawBaseUrl}/${this.encodePath(agentJsonRel)}`;
            try {
                const remoteMeta = JSON.parse(await this.httpGetText(agentJsonUrl));
                agentDef = { ...remoteMeta, ...agentDef, instructions: agentDef.instructions || remoteMeta.instructions };
                if (!agentDef.skillFile && remoteMeta.skillFile) {
                    agentDef.skillFile = remoteMeta.skillFile;
                }
                if (!agentDef.templates && remoteMeta.templates) {
                    agentDef.templates = remoteMeta.templates;
                }
            } catch (err: any) {
                if (agentDef.agentJson || !agentDef.name || !agentDef.version) {
                    throw new Error(`Failed to load agent metadata (${agentJsonRel}): ${err?.message || String(err)}`);
                }
            }
        }

        const skillCandidate = agentDef.skillFile || (!agentDef.instructions && agentDir ? 'SKILL.md' : undefined);
        if (skillCandidate && !agentDef.instructions) {
            const skillRel = this.resolveRelativeAssetPath(agentDir, skillCandidate);
            if (!AgentLoader.isSafeRelativePath(skillRel)) {
                throw new Error(`Unsafe skillFile path "${skillRel}".`);
            }
            const skillUrl = `${rawBaseUrl}/${this.encodePath(skillRel)}`;
            try {
                agentDef.instructions = await this.httpGetText(skillUrl);
                agentDef.skillFile = skillCandidate;
            } catch (err: any) {
                if (agentDef.skillFile) {
                    throw new Error(`Failed to load prompt file (${skillRel}): ${err?.message || String(err)}`);
                }
            }
        }

        if (Array.isArray(agentDef.templates) && agentDef.templates.length > 0 && !agentDef.supportingFiles) {
            const supportingFiles: AgentSupportingFile[] = [];
            for (const tplPath of agentDef.templates) {
                if (typeof tplPath !== 'string' || !tplPath.trim() || !AgentLoader.isSafeRelativePath(tplPath)) {
                    continue;
                }
                const tplRel = this.resolveRelativeAssetPath(agentDir, tplPath);
                const tplUrl = `${rawBaseUrl}/${this.encodePath(tplRel)}`;
                try {
                    const content = await this.httpGetText(tplUrl);
                    supportingFiles.push({ path: tplPath, content });
                } catch (err: any) {
                    console.warn(`[GitHubAgentService] Could not fetch template ${tplUrl}:`, err?.message);
                }
            }
            if (supportingFiles.length > 0) {
                agentDef.supportingFiles = supportingFiles;
            }
        }

        if (!agentDef.version) {
            agentDef.version = '1.0.0';
        }

        return agentDef;
    }

    private determineAgentDir(agent: Partial<AgentDefinition>): string | undefined {
        if (agent.path && typeof agent.path === 'string') {
            return agent.path.replace(/^\/+|\/+$/g, '');
        }
        if (agent.agentJson && typeof agent.agentJson === 'string') {
            const normalized = agent.agentJson.replace(/^\/+/, '');
            const idx = normalized.lastIndexOf('/');
            return idx >= 0 ? normalized.substring(0, idx) : '';
        }
        if (agent.id && typeof agent.id === 'string') {
            return `agents/${agent.id}`;
        }
        return undefined;
    }

    private resolveRelativeAssetPath(agentDir: string | undefined, assetPath: string): string {
        const cleaned = assetPath.replace(/^\/+/, '').replace(/^\.\//, '');
        if (/^https?:\/\//i.test(cleaned)) {
            return cleaned;
        }
        if (cleaned.startsWith('agents/') || !agentDir) {
            return cleaned;
        }
        return this.joinUrlPath(agentDir, cleaned);
    }

    private joinUrlPath(...segments: string[]): string {
        return segments
            .filter(Boolean)
            .map(s => s.replace(/^\/+|\/+$/g, ''))
            .filter(Boolean)
            .join('/');
    }

    private encodePath(relPath: string): string {
        return relPath
            .split('/')
            .map(segment => encodeURIComponent(segment))
            .join('/');
    }

    private httpGetText(targetUrl: string, redirectCount = 0): Promise<string> {
        if (redirectCount > GitHubAgentService.MAX_REDIRECTS) {
            return Promise.reject(new Error(`Too many redirects while fetching ${targetUrl}`));
        }

        return new Promise((resolve, reject) => {
            let urlObj: URL;
            try {
                urlObj = new URL(targetUrl);
            } catch {
                reject(new Error(`Invalid request URL: ${targetUrl}`));
                return;
            }

            const client = urlObj.protocol === 'http:' ? http : https;
            // Bypass raw.githubusercontent.com CDN cache so Refresh always fetches the latest pushed files
            if (urlObj.hostname.toLowerCase() === 'raw.githubusercontent.com' && !urlObj.searchParams.has('_ts')) {
                urlObj.searchParams.set('_ts', String(Date.now()));
            }
            const req = client.get(
                urlObj,
                {
                    headers: {
                        'User-Agent': 'ai-agent-hub-vscode-extension/0.0.1',
                        'Accept': 'application/json, text/plain, */*',
                        'Cache-Control': 'no-cache',
                        'Pragma': 'no-cache'
                    }
                },
                (res) => {
                    const status = res.statusCode || 0;

                    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
                        res.resume();
                        const nextUrl = new URL(res.headers.location, targetUrl).toString();
                        this.httpGetText(nextUrl, redirectCount + 1).then(resolve, reject);
                        return;
                    }

                    let data = '';
                    res.setEncoding('utf8');
                    res.on('data', chunk => {
                        data += chunk;
                    });
                    res.on('end', () => {
                        if (status >= 200 && status < 300) {
                            resolve(data);
                            return;
                        }
                        if (status === 404) {
                            reject(new Error(`Resource not found (404): ${targetUrl}`));
                            return;
                        }
                        if (status === 403 || status === 429) {
                            const remaining = res.headers['x-ratelimit-remaining'];
                            if (status === 429 || remaining === '0') {
                                reject(new Error(`GitHub rate limit exceeded (HTTP ${status}). Please try again later.`));
                                return;
                            }
                            reject(new Error(`Access denied (HTTP ${status}) for ${targetUrl}. Ensure the repository is public.`));
                            return;
                        }
                        reject(new Error(`GitHub request failed (HTTP ${status}) for ${targetUrl}`));
                    });
                }
            );

            req.setTimeout(GitHubAgentService.REQUEST_TIMEOUT_MS, () => {
                req.destroy(new Error(`Request timed out after ${GitHubAgentService.REQUEST_TIMEOUT_MS / 1000}s: ${targetUrl}`));
            });

            req.on('error', (err: any) => {
                reject(new Error(`Network error fetching ${targetUrl}: ${err?.message || String(err)}`));
            });
        });
    }
}
