import * as vscode from 'vscode';
import { AgentRegistry } from '../core/agent/AgentRegistry';
import { IdeDetectionService } from './IdeDetectionService';
import { EventBus } from '../core/events/EventBus';
import { ConfigManager } from '../core/config/ConfigManager';
import { ChatProviderId, ExecutionResult, ExecutionStatus } from '../core/agent/AgentDefinition';
import { MissingReferenceError, PromptBuilder } from './PromptBuilder';
import { AgentStorageService } from './AgentStorageService';
import { Logger } from './Logger';

export class AgentService {
    private inFlightAgents = new Set<string>();
    private isAnyExecutionRunning = false;

    constructor(
        private registry: AgentRegistry,
        private ideDetection: IdeDetectionService,
        private eventBus: EventBus,
        private storageService?: AgentStorageService
    ) {}

    /**
     * Executes an agent by preparing its complete prompt and routing it to the
     * detected IDE adapter / selected chat provider.
     * NEVER creates or modifies any files in the workspace.
     */
    async playAgent(
        agentId: string,
        providerId?: ChatProviderId,
        onStatus?: (status: ExecutionStatus, message: string) => void
    ): Promise<ExecutionResult> {
        const currentIde = this.ideDetection.detectCurrentIde();
        const agent = this.registry.getById(agentId);

        if (!agent) {
            const message = `Agent not found: ${agentId}`;
            Logger.error('AgentService', message);
            onStatus?.('failed', message);
            return { status: 'failed', message, ide: currentIde, providerId, agentId };
        }

        const hasInstructions = Boolean(agent.instructions && agent.instructions.trim());
        const hasTemplates = Boolean(Array.isArray(agent.supportingFiles) && agent.supportingFiles.length > 0);
        if (!hasInstructions && !hasTemplates) {
            const message = `Agent "${agent.name}" has no instructions or prompt content to run.`;
            Logger.error('AgentService', message);
            onStatus?.('failed', message);
            return { status: 'failed', message, ide: currentIde, providerId, agentId };
        }

        if (this.inFlightAgents.has(agentId) || this.isAnyExecutionRunning) {
            const message = `An execution request is already in progress. Please wait before running "${agent.name}" again.`;
            Logger.warn('AgentService', message);
            return { status: 'failed', message, ide: currentIde, providerId, agentId };
        }

        this.inFlightAgents.add(agentId);
        this.isAnyExecutionRunning = true;

        try {
            onStatus?.('preparing', `Preparing prompt and resolving references for "${agent.name}"...`);
            this.eventBus.emit('agentSelected', agentId);

            const fullPrompt = await PromptBuilder.buildWithReferences(agent, this.storageService);
            const adapterOverride = ConfigManager.defaultAdapter || undefined;
            const adapter = this.ideDetection.getActiveAdapter(adapterOverride);
            const preferredProvider = providerId || ConfigManager.selectedProvider || undefined;

            Logger.info(
                'AgentService',
                `playAgent id="${agent.id}" ide="${currentIde}" adapter="${adapter.id}" provider="${preferredProvider || 'auto'}" promptChars=${fullPrompt.length} templates=${agent.supportingFiles?.length || 0}`
            );

            const result = await adapter.executePrompt(fullPrompt, agent, {
                providerId: preferredProvider,
                onStatus
            });

            Logger.info('AgentService', `playAgent completed id="${agent.id}" status="${result.status}"`);
            onStatus?.(result.status, result.message);
            this.eventBus.emit('agentExecutionRequested', {
                agentId: agent.id,
                adapterId: adapter.id,
                providerId: result.providerId,
                status: result.status
            });

            return result;
        } catch (err: any) {
            const message = err instanceof MissingReferenceError
                ? err.message
                : `Failed to run "${agent.name}": ${err?.message || String(err)}`;
            Logger.error('AgentService', message);
            onStatus?.('failed', message);
            if (err instanceof MissingReferenceError && typeof vscode.window?.showErrorMessage === 'function') {
                void vscode.window.showErrorMessage(message, 'Refresh Agents').then(choice => {
                    if (choice === 'Refresh Agents') {
                        void vscode.commands.executeCommand('aiAgentHub.refreshAgents');
                    }
                });
            }
            return { status: 'failed', message, ide: currentIde, providerId, agentId };
        } finally {
            this.inFlightAgents.delete(agentId);
            this.isAnyExecutionRunning = false;
        }
    }

    async executeAgent(agentId: string): Promise<void> {
        const agent = this.registry.getById(agentId);
        if (!agent) {
            throw new Error(`Agent not found: ${agentId}`);
        }

        this.eventBus.emit('agentSelected', agentId);
        const adapterOverride = ConfigManager.defaultAdapter || undefined;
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
