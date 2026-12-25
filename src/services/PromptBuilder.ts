import { AgentDefinition } from '../core/agent/AgentDefinition';

export class PromptBuilder {
    /**
     * Builds the complete, untruncated prompt payload for an agent,
     * combining its full Markdown prompt/instructions and all supporting files.
     */
    public static build(agent: AgentDefinition): string {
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

        const instructions = agent.instructions ? agent.instructions.trim() : '';
        if (instructions) {
            sections.push(`## Instructions\n\n${instructions}`);
        }

        if (Array.isArray(agent.supportingFiles) && agent.supportingFiles.length > 0) {
            const fileBlocks = agent.supportingFiles
                .filter(f => f && typeof f.content === 'string' && f.content.trim().length > 0)
                .map(f => `### Supporting File: ${f.path}\n\n${f.content.trim()}`);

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
