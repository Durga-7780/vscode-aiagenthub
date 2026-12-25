"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentLoader = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
class AgentLoader {
    registry;
    constructor(registry) {
        this.registry = registry;
    }
    /**
     * Validates that a repository-relative path cannot escape the repository root
     * (blocks .., absolute paths, drive letters, backslashes, URL schemes, null bytes).
     */
    static isSafeRelativePath(rawPath) {
        if (typeof rawPath !== 'string') {
            return false;
        }
        const trimmed = rawPath.trim();
        if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) {
            return false;
        }
        if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
            return false;
        }
        const segments = trimmed.split('/');
        for (const seg of segments) {
            if (seg === '..' || seg === '') {
                // Disallow parent traversal and empty segments (double slashes)
                if (seg === '..') {
                    return false;
                }
            }
        }
        const normalized = path.posix.normalize(trimmed);
        if (normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) {
            return false;
        }
        return true;
    }
    /**
     * Returns true when parsed JSON follows the central manifest format
     * (has schemaVersion or entries with promptPath/filename/enabled).
     */
    static isCentralManifest(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return false;
        }
        const obj = raw;
        if (!Array.isArray(obj.agents)) {
            return false;
        }
        if (obj.schemaVersion !== undefined) {
            return true;
        }
        return obj.agents.some(e => e &&
            typeof e === 'object' &&
            ('promptPath' in e || 'filename' in e || 'enabled' in e || 'tooltip' in e));
    }
    /**
     * Validates the central agents.json manifest container structure.
     * Individual agent entries are validated separately so invalid entries
     * can be skipped without breaking valid agents.
     */
    static validateCentralManifest(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error('Invalid central manifest: expected a JSON object.');
        }
        const obj = raw;
        if (obj.schemaVersion === undefined || (typeof obj.schemaVersion !== 'string' && typeof obj.schemaVersion !== 'number')) {
            throw new Error('Invalid central manifest: missing or invalid "schemaVersion".');
        }
        if (!Array.isArray(obj.agents)) {
            throw new Error('Invalid central manifest: missing "agents" array.');
        }
        return {
            schemaVersion: obj.schemaVersion,
            agents: obj.agents
        };
    }
    /**
     * Validates a single entry inside the central manifest.
     */
    static validateManifestEntry(raw, index) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error(`agents[${index}]: entry must be a JSON object.`);
        }
        const e = raw;
        if (!e.id || typeof e.id !== 'string' || !e.id.trim()) {
            throw new Error(`agents[${index}]: missing required field "id".`);
        }
        if (!e.name || typeof e.name !== 'string' || !e.name.trim()) {
            throw new Error(`Agent "${e.id}": missing required field "name".`);
        }
        if (e.enabled !== undefined && typeof e.enabled !== 'boolean') {
            throw new Error(`Agent "${e.id}": field "enabled" must be a boolean.`);
        }
        if (e.enabled !== false) {
            if (!e.promptPath || typeof e.promptPath !== 'string' || !e.promptPath.trim()) {
                throw new Error(`Agent "${e.id}": missing required field "promptPath".`);
            }
            if (!AgentLoader.isSafeRelativePath(e.promptPath)) {
                throw new Error(`Agent "${e.id}": unsafe or invalid promptPath "${e.promptPath}".`);
            }
        }
        if (e.supportingFiles !== undefined) {
            if (!Array.isArray(e.supportingFiles)) {
                throw new Error(`Agent "${e.id}": "supportingFiles" must be an array of relative file paths.`);
            }
        }
        if (e.tags !== undefined && (!Array.isArray(e.tags) || e.tags.some(t => typeof t !== 'string'))) {
            throw new Error(`Agent "${e.id}": "tags" must be an array of strings.`);
        }
        return {
            ...e,
            id: e.id.trim(),
            name: e.name.trim(),
            promptPath: typeof e.promptPath === 'string' ? e.promptPath.trim() : '',
            version: (typeof e.version === 'string' && e.version.trim()) ? e.version.trim() : '1.0.0',
            description: typeof e.description === 'string' ? e.description : '',
            enabled: e.enabled !== false
        };
    }
    /**
     * Backward-compatible local directory loader for bundled agents/ and agents/examples/.
     */
    async loadFromDirectory(directory) {
        const loaded = [];
        try {
            await fs.promises.access(directory);
        }
        catch {
            console.warn(`Agents directory does not exist: ${directory}`);
            return loaded;
        }
        try {
            const entries = await fs.promises.readdir(directory, { withFileTypes: true });
            const loadPromises = entries.map(async (entry) => {
                if (!entry.isDirectory()) {
                    return;
                }
                const agentDir = path.join(directory, entry.name);
                const agentJsonPath = path.join(agentDir, 'agent.json');
                try {
                    const content = await fs.promises.readFile(agentJsonPath, 'utf8');
                    const agentDef = JSON.parse(content);
                    const candidateSkill = agentDef.skillFile || (!agentDef.instructions ? 'SKILL.md' : undefined);
                    if (candidateSkill) {
                        const skillPath = path.join(agentDir, candidateSkill);
                        try {
                            agentDef.instructions = await fs.promises.readFile(skillPath, 'utf8');
                            agentDef.skillFile = candidateSkill;
                        }
                        catch (skillErr) {
                            if (agentDef.skillFile) {
                                throw new Error(`Missing referenced skill file "${skillPath}": ${skillErr.message}`);
                            }
                        }
                    }
                    const supportingFiles = [];
                    if (Array.isArray(agentDef.templates)) {
                        for (const relPath of agentDef.templates) {
                            const fullPath = path.join(agentDir, relPath);
                            try {
                                const fileContent = await fs.promises.readFile(fullPath, 'utf8');
                                supportingFiles.push({ path: relPath, content: fileContent });
                            }
                            catch (tplErr) {
                                console.warn(`Could not read template file ${fullPath}:`, tplErr.message);
                            }
                        }
                    }
                    if (supportingFiles.length > 0) {
                        agentDef.supportingFiles = supportingFiles;
                    }
                    AgentLoader.validate(agentDef);
                    this.registry.register(agentDef);
                    loaded.push(agentDef);
                    console.log(`Loaded agent: ${agentDef.id}`);
                }
                catch (error) {
                    if (error.code !== 'ENOENT') {
                        console.error(`Failed to load agent from ${agentJsonPath}:`, error);
                    }
                }
            });
            await Promise.all(loadPromises);
        }
        catch (error) {
            console.error(`Error reading agents directory: ${directory}`, error);
        }
        return loaded;
    }
    static validate(agent) {
        if (!agent || typeof agent !== 'object') {
            throw new Error('Invalid agent definition: expected an object');
        }
        const a = agent;
        if (!a.id || typeof a.id !== 'string' || !a.id.trim()) {
            throw new Error('Invalid agent definition: missing required field "id"');
        }
        if (!a.name || typeof a.name !== 'string' || !a.name.trim()) {
            throw new Error(`Invalid agent definition (${a.id}): missing required field "name"`);
        }
        if (!a.version || typeof a.version !== 'string' || !a.version.trim()) {
            throw new Error(`Invalid agent definition (${a.id}): missing required field "version"`);
        }
        if (typeof a.description !== 'string') {
            a.description = '';
        }
        const hasInstructions = Boolean(a.instructions && a.instructions.trim());
        const hasSkill = Boolean(a.skillFile && a.skillFile.trim());
        const hasPromptPath = Boolean(a.promptPath && a.promptPath.trim());
        if (!hasInstructions && !hasSkill && !hasPromptPath) {
            throw new Error(`Invalid agent definition (${a.id}): missing "instructions", "skillFile", or "promptPath"`);
        }
    }
}
exports.AgentLoader = AgentLoader;
//# sourceMappingURL=AgentLoader.js.map