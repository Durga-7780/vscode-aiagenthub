"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentService = void 0;
const ConfigManager_1 = require("../core/config/ConfigManager");
const PromptBuilder_1 = require("./PromptBuilder");
const Logger_1 = require("./Logger");
class AgentService {
    registry;
    ideDetection;
    eventBus;
    inFlightAgents = new Set();
    isAnyExecutionRunning = false;
    constructor(registry, ideDetection, eventBus) {
        this.registry = registry;
        this.ideDetection = ideDetection;
        this.eventBus = eventBus;
    }
    /**
     * Executes an agent by preparing its complete prompt and routing it to the
     * detected IDE adapter / selected chat provider.
     * NEVER creates or modifies any files in the workspace.
     */
    async playAgent(agentId, providerId, onStatus) {
        const currentIde = this.ideDetection.detectCurrentIde();
        const agent = this.registry.getById(agentId);
        if (!agent) {
            const message = `Agent not found: ${agentId}`;
            Logger_1.Logger.error('AgentService', message);
            onStatus?.('failed', message);
            return { status: 'failed', message, ide: currentIde, providerId, agentId };
        }
        const hasInstructions = Boolean(agent.instructions && agent.instructions.trim());
        const hasTemplates = Boolean(Array.isArray(agent.supportingFiles) && agent.supportingFiles.length > 0);
        if (!hasInstructions && !hasTemplates) {
            const message = `Agent "${agent.name}" has no instructions or prompt content to run.`;
            Logger_1.Logger.error('AgentService', message);
            onStatus?.('failed', message);
            return { status: 'failed', message, ide: currentIde, providerId, agentId };
        }
        if (this.inFlightAgents.has(agentId) || this.isAnyExecutionRunning) {
            const message = `An execution request is already in progress. Please wait before running "${agent.name}" again.`;
            Logger_1.Logger.warn('AgentService', message);
            return { status: 'failed', message, ide: currentIde, providerId, agentId };
        }
        this.inFlightAgents.add(agentId);
        this.isAnyExecutionRunning = true;
        try {
            onStatus?.('preparing', `Preparing prompt for "${agent.name}"...`);
            this.eventBus.emit('agentSelected', agentId);
            const fullPrompt = PromptBuilder_1.PromptBuilder.build(agent);
            const adapterOverride = ConfigManager_1.ConfigManager.defaultAdapter || undefined;
            const adapter = this.ideDetection.getActiveAdapter(adapterOverride);
            const preferredProvider = providerId || ConfigManager_1.ConfigManager.selectedProvider || undefined;
            Logger_1.Logger.info('AgentService', `playAgent id="${agent.id}" ide="${currentIde}" adapter="${adapter.id}" provider="${preferredProvider || 'auto'}" promptChars=${fullPrompt.length} templates=${agent.supportingFiles?.length || 0}`);
            const result = await adapter.executePrompt(fullPrompt, agent, {
                providerId: preferredProvider,
                onStatus
            });
            Logger_1.Logger.info('AgentService', `playAgent completed id="${agent.id}" status="${result.status}"`);
            onStatus?.(result.status, result.message);
            this.eventBus.emit('agentExecutionRequested', {
                agentId: agent.id,
                adapterId: adapter.id,
                providerId: result.providerId,
                status: result.status
            });
            return result;
        }
        catch (err) {
            const message = `Failed to run "${agent.name}": ${err?.message || String(err)}`;
            Logger_1.Logger.error('AgentService', message);
            onStatus?.('failed', message);
            return { status: 'failed', message, ide: currentIde, providerId, agentId };
        }
        finally {
            this.inFlightAgents.delete(agentId);
            this.isAnyExecutionRunning = false;
        }
    }
    async executeAgent(agentId) {
        const agent = this.registry.getById(agentId);
        if (!agent) {
            throw new Error(`Agent not found: ${agentId}`);
        }
        this.eventBus.emit('agentSelected', agentId);
        const adapterOverride = ConfigManager_1.ConfigManager.defaultAdapter || undefined;
        let adapter = this.ideDetection.getActiveAdapter(adapterOverride);
        if (!(await adapter.isAvailable())) {
            const fallback = this.ideDetection.getAdapter('vscode');
            if (fallback) {
                adapter = fallback;
            }
        }
        await adapter.sendAgent(agent);
        this.eventBus.emit('agentExecutionRequested', { agentId: agent.id, adapterId: adapter.id });
    }
}
exports.AgentService = AgentService;
//# sourceMappingURL=AgentService.js.map