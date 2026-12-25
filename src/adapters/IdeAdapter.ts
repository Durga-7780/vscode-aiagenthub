import { AgentDefinition, ChatProviderId, ExecutionResult, ExecutionStatus } from '../core/agent/AgentDefinition';

export interface ExecutionOptions {
    providerId?: ChatProviderId;
    onStatus?: (status: ExecutionStatus, message: string) => void;
}

export interface IdeAdapter {
    readonly id: string;
    readonly displayName: string;
    isAvailable(): Promise<boolean>;
    activate(context?: import('vscode').ExtensionContext): Promise<void>;
    sendAgent(agent: AgentDefinition): Promise<void>;
    sendPrompt(prompt: string): Promise<void>;
    executePrompt(prompt: string, agent: AgentDefinition, options?: ExecutionOptions): Promise<ExecutionResult>;
}
