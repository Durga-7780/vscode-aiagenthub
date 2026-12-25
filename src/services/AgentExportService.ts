import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AgentDefinition } from '../core/agent/AgentDefinition';
import { DetectedIdeId } from './IdeDetectionService';

/**
 * Explicitly exports agent files into the workspace when the user chooses the
 * Export action. Completely separate from Play (which never writes files).
 */
export class AgentExportService {
    public async exportAgentsToWorkspace(
        agents: AgentDefinition[],
        targetIde: DetectedIdeId
    ): Promise<{ exportedCount: number; targetDir: string }> {
        if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
            throw new Error('Open a workspace folder before exporting agent files.');
        }

        const workspaceRoot = vscode.workspace.workspaceFolders[0].uri.fsPath;
        // Preserve existing .github/agents layout for VS Code/Cursor; use .agents/skills for Antigravity
        const targetDir = targetIde === 'antigravity'
            ? path.join(workspaceRoot, '.agents', 'skills')
            : path.join(workspaceRoot, '.github', 'agents');

        await fs.promises.mkdir(targetDir, { recursive: true });

        for (const agent of agents) {
            const folderName = (agent.id || agent.name.replace(/\s+/g, '-').toLowerCase()).replace(/[^a-zA-Z0-9._-]/g, '-');
            const agentFolder = path.join(targetDir, folderName);
            await fs.promises.mkdir(agentFolder, { recursive: true });

            const skillFileName = agent.skillFile || 'SKILL.md';
            const skillFilePath = path.join(agentFolder, path.basename(skillFileName));
            const rawInstructions = agent.instructions || `# ${agent.name}\n\n${agent.description || ''}\n`;

            const finalSkillContent = targetIde === 'antigravity'
                ? this.ensureFrontmatter(agent, rawInstructions)
                : rawInstructions;

            await fs.promises.writeFile(skillFilePath, finalSkillContent, 'utf8');

            if (targetIde !== 'antigravity') {
                const agentJsonPath = path.join(agentFolder, 'agent.json');
                const metadata = { ...agent, instructions: undefined, supportingFiles: undefined, skillFile: path.basename(skillFileName) };
                await fs.promises.writeFile(agentJsonPath, JSON.stringify(metadata, null, 2), 'utf8');
            }

            if (Array.isArray(agent.supportingFiles)) {
                for (const tpl of agent.supportingFiles) {
                    const tplTarget = path.join(agentFolder, tpl.path);
                    await fs.promises.mkdir(path.dirname(tplTarget), { recursive: true });
                    await fs.promises.writeFile(tplTarget, tpl.content, 'utf8');
                }
            }
        }

        return { exportedCount: agents.length, targetDir };
    }

    private ensureFrontmatter(agent: AgentDefinition, content: string): string {
        if (content.trimStart().startsWith('---')) {
            return content;
        }
        const safeName = (agent.id || agent.name).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
        const safeDesc = (agent.description || `Agent instructions for ${agent.name}`).replace(/\r?\n/g, ' ').trim();
        return `---\nname: ${safeName}\ndescription: ${JSON.stringify(safeDesc)}\n---\n\n${content}`;
    }
}
