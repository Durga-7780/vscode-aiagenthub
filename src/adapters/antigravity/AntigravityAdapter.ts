import * as http from 'http';
import * as https from 'https';
import { URL } from 'url';
import * as vscode from 'vscode';
import { ExecutionOptions, IdeAdapter } from '../IdeAdapter';
import { AgentDefinition, ExecutionResult } from '../../core/agent/AgentDefinition';
import { ClipboardFallbackService } from '../../services/ClipboardFallbackService';
import { Logger } from '../../services/Logger';

interface ConversationApiResponse {
    conversation?: {
        id?: string;
        state?: {
            runState?: string;
            summary?: string;
        };
    };
}

export class AntigravityAdapter implements IdeAdapter {
    id = 'antigravity';
    displayName = 'Google Antigravity';

    // Focus/open commands only — antigravity.toggleChatFocus only focuses the chat input,
    // it does NOT insert or submit prompts.
    private static readonly VERIFIED_CHAT_CANDIDATES = [
        'antigravity.prioritized.chat.open',
        'antigravity.prioritized.chat.openNewConversation',
        'antigravity.toggleChatFocus'
    ];

    private static readonly CONVERSATION_API_TIMEOUT_MS = 10000;

    constructor(
        private readonly clipboardFallback: ClipboardFallbackService = new ClipboardFallbackService()
    ) {}

    async isAvailable(): Promise<boolean> {
        const appName = (vscode.env.appName || '').toLowerCase();
        const uriScheme = (vscode.env.uriScheme || '').toLowerCase();
        return appName.includes('antigravity') || uriScheme.includes('antigravity');
    }

    async activate(): Promise<void> {
        const appName = vscode.env.appName || '';
        const uriScheme = vscode.env.uriScheme || '';
        const hasLsAddress = Boolean(process.env.ANTIGRAVITY_LS_ADDRESS);
        const hasCsrfToken = Boolean(process.env.ANTIGRAVITY_CSRF_TOKEN);
        const hasProjectId = Boolean(process.env.ANTIGRAVITY_PROJECT_ID);
        const hasVsCodeHost = Boolean(process.env.ANTIGRAVITY_VSCODE_HOST);

        Logger.info(
            'AntigravityAdapter',
            `Activated (appName="${appName}", uriScheme="${uriScheme}", env: lsAddress=${hasLsAddress}, csrfToken=${hasCsrfToken}, projectId=${hasProjectId}, vscodeHost=${hasVsCodeHost})`
        );

        try {
            const allCommands = await vscode.commands.getCommands(true);
            const agyCommands = allCommands.filter(
                cmd => cmd.toLowerCase().includes('antigravity') && /chat|agent|focus|conversation|prompt|send/i.test(cmd)
            );
            Logger.info(
                'AntigravityAdapter',
                `Discovered ${agyCommands.length} Antigravity chat/agent command(s): ${agyCommands.slice(0, 40).join(', ') || 'none'}`
            );
        } catch (err: any) {
            Logger.warn('AntigravityAdapter', `Could not enumerate Antigravity commands: ${err?.message || String(err)}`);
        }
    }

    async sendAgent(agent: AgentDefinition): Promise<void> {
        await this.executePrompt(agent.instructions || agent.description || agent.name, agent);
    }

    async sendPrompt(prompt: string): Promise<void> {
        await this.executePrompt(
            prompt,
            { id: 'prompt', name: 'Prompt', description: '', version: '1.0.0' }
        );
    }

    async executePrompt(
        prompt: string,
        agent: AgentDefinition,
        options?: ExecutionOptions
    ): Promise<ExecutionResult> {
        const lsAddress = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
        const csrfToken = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
        const projectId = (process.env.ANTIGRAVITY_PROJECT_ID || '').trim();

        Logger.info(
            'AntigravityAdapter',
            `[Step 1/4] Preparing execution for agent="${agent.id}" (${prompt.length} chars, lsAddressPresent=${Boolean(lsAddress)}, csrfTokenPresent=${Boolean(csrfToken)}, projectIdPresent=${Boolean(projectId)})`
        );

        // Path A: Official documented ConversationService/CreateConversation HTTP+JSON API
        // Only used when Antigravity explicitly exposes ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN
        // in the environment. Never probes undocumented ports/files/processes.
        let apiFallbackReason: string | undefined;
        if (lsAddress && csrfToken) {
            options?.onStatus?.('opening', 'Creating Google Antigravity conversation and submitting prompt...');
            Logger.info('AntigravityAdapter', '[Step 2/4] Attempting official ConversationService/CreateConversation API...');
            try {
                const created = await this.createConversationViaApi(lsAddress, csrfToken, projectId, agent, prompt);
                const convId = created.conversation?.id;
                const runState = created.conversation?.state?.runState || 'UNKNOWN';
                if (!convId) {
                    throw new Error('ConversationService/CreateConversation returned no conversation.id.');
                }

                // Best-effort: focus chat panel so the user can see Antigravity working
                const focusedCommand = await this.focusNativeAgentChat();
                const message = `Started Google Antigravity conversation "${agent.name}" (id=${convId}, state=${runState}).${focusedCommand ? ` Focused chat (${focusedCommand}).` : ''}`;
                Logger.info('AntigravityAdapter', `[Step 4/4] ${message}`);
                vscode.window.showInformationMessage(message);

                return {
                    status: 'submitted',
                    message,
                    ide: this.id,
                    providerId: 'antigravity',
                    providerLabel: this.displayName,
                    agentId: agent.id
                };
            } catch (err: any) {
                apiFallbackReason = err?.message || String(err);
                Logger.warn(
                    'AntigravityAdapter',
                    `ConversationService/CreateConversation failed (${apiFallbackReason}); falling back to clipboard + chat focus.`
                );
            }
        } else {
            apiFallbackReason = 'Google Antigravity Extension Host does not expose ANTIGRAVITY_LS_ADDRESS/ANTIGRAVITY_CSRF_TOKEN or a public prompt-submission command.';
            Logger.info('AntigravityAdapter', `[Step 2/4] Official ConversationService env vars not present; using clipboard + focus fallback.`);
        }

        // Path B: Safe clipboard + focus fallback (NEVER claims 'submitted')
        Logger.info('AntigravityAdapter', `[Step 2/4] Writing complete prompt (${prompt.length} chars) to clipboard...`);
        const clipResult = await this.clipboardFallback.writePrompt(prompt, agent);
        if (!clipResult.ok) {
            const failMessage = `Failed to copy prompt for "${agent.name}" to clipboard: ${clipResult.error}. Check the "AI Agent Hub" Output panel for details.`;
            vscode.window.showErrorMessage(failMessage);
            return {
                status: 'failed',
                message: failMessage,
                ide: this.id,
                providerId: 'antigravity',
                providerLabel: this.displayName,
                agentId: agent.id
            };
        }

        options?.onStatus?.('opening', 'Focusing Google Antigravity Agent chat...');
        Logger.info('AntigravityAdapter', '[Step 3/4] Attempting to focus Google Antigravity Agent chat via registered command...');
        const focusedCommand = await this.focusNativeAgentChat();

        const reasonPrefix = focusedCommand
            ? `Google Antigravity chat focused (${focusedCommand}).`
            : 'Could not automatically focus Google Antigravity Agent chat.';
        const message = `${reasonPrefix} ${apiFallbackReason} The complete prompt for "${agent.name}" (${prompt.length} chars) was copied to your clipboard. Press Ctrl+V (Cmd+V) and Enter to run it.`;

        Logger.info(
            'AntigravityAdapter',
            `[Step 4/4] Completed fallback handoff: status="copied", focusedCommand=${focusedCommand || 'none'}, clipboardVerified=${clipResult.verified}`
        );
        vscode.window.showInformationMessage(message);

        return {
            status: 'copied',
            message,
            ide: this.id,
            providerId: 'antigravity',
            providerLabel: this.displayName,
            agentId: agent.id
        };
    }

    private createConversationViaApi(
        lsAddress: string,
        csrfToken: string,
        projectId: string,
        agent: AgentDefinition,
        prompt: string
    ): Promise<ConversationApiResponse> {
        const base = /^https?:\/\//i.test(lsAddress) ? lsAddress : `http://${lsAddress}`;
        const endpoint = new URL('/product.v1.ConversationService/CreateConversation', base);
        const bodyObj: Record<string, unknown> = {
            title: agent.name,
            tags: ['ai-agent-hub', agent.id],
            prompt: [{ text: prompt }]
        };
        if (projectId) {
            bodyObj.projectId = projectId;
        }
        const payload = JSON.stringify(bodyObj);

        return new Promise((resolve, reject) => {
            const client = endpoint.protocol === 'https:' ? https : http;
            const req = client.request(
                endpoint,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(payload, 'utf8'),
                        'Connect-Protocol-Version': '1',
                        'x-antigravity-csrf-token': csrfToken
                    }
                },
                (res) => {
                    let data = '';
                    res.setEncoding('utf8');
                    res.on('data', chunk => {
                        data += chunk;
                    });
                    res.on('end', () => {
                        const status = res.statusCode || 0;
                        if (status < 200 || status >= 300) {
                            reject(new Error(`ConversationService HTTP ${status}: ${data.slice(0, 200)}`));
                            return;
                        }
                        try {
                            const parsed = JSON.parse(data) as ConversationApiResponse;
                            resolve(parsed);
                        } catch (parseErr: any) {
                            reject(new Error(`Invalid JSON from ConversationService: ${parseErr?.message || String(parseErr)}`));
                        }
                    });
                }
            );

            req.setTimeout(AntigravityAdapter.CONVERSATION_API_TIMEOUT_MS, () => {
                req.destroy(new Error(`ConversationService request timed out after ${AntigravityAdapter.CONVERSATION_API_TIMEOUT_MS / 1000}s`));
            });

            req.on('error', (err: any) => {
                reject(new Error(`ConversationService network error: ${err?.message || String(err)}`));
            });

            req.write(payload);
            req.end();
        });
    }

    private async focusNativeAgentChat(): Promise<string | undefined> {
        let allCommands: string[];
        try {
            allCommands = await vscode.commands.getCommands(true);
        } catch (err: any) {
            Logger.warn('AntigravityAdapter', `vscode.commands.getCommands failed: ${err?.message || String(err)}`);
            return undefined;
        }

        const commandSet = new Set(allCommands);
        const presentCandidates = AntigravityAdapter.VERIFIED_CHAT_CANDIDATES.filter(cmd => commandSet.has(cmd));
        Logger.info(
            'AntigravityAdapter',
            `Matched chat-focus command candidates: ${presentCandidates.join(', ') || 'none'}`
        );

        for (const cmd of presentCandidates) {
            try {
                Logger.info('AntigravityAdapter', `Invoking "${cmd}" (focus only — does not submit prompt)...`);
                await vscode.commands.executeCommand(cmd);
                Logger.info('AntigravityAdapter', `Successfully invoked "${cmd}".`);
                return cmd;
            } catch (err: any) {
                Logger.warn('AntigravityAdapter', `Command "${cmd}" failed: ${err?.message || String(err)}`);
            }
        }

        return undefined;
    }
}
