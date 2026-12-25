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
exports.ClaudeAdapter = void 0;
const vscode = __importStar(require("vscode"));
const ClipboardFallbackService_1 = require("../../services/ClipboardFallbackService");
/**
 * Helper adapter for detecting/opening Anthropic Claude Code extension in VS Code.
 * Automatic prompt submission is not supported by Claude Code's public extension API.
 */
class ClaudeAdapter {
    clipboardFallback;
    id = 'claude';
    displayName = 'Claude';
    static OPEN_COMMANDS = [
        'claude-vscode.sidebar.open',
        'claude-vscode.editor.open',
        'claude-vscode.editor.openLast',
        'claude-vscode.newConversation',
        'claude-code.open'
    ];
    constructor(clipboardFallback = new ClipboardFallbackService_1.ClipboardFallbackService()) {
        this.clipboardFallback = clipboardFallback;
    }
    async isAvailable() {
        return vscode.extensions.all.some(ext => ext.id.toLowerCase() === 'anthropic.claude-code');
    }
    async activate() {
        console.log('ClaudeAdapter activated');
    }
    async sendAgent(agent) {
        await this.executePrompt(agent.instructions || agent.description || agent.name, agent);
    }
    async sendPrompt(prompt) {
        await vscode.env.clipboard.writeText(prompt);
        vscode.window.showInformationMessage('Prompt copied to clipboard. Paste it into Claude chat to run it.');
    }
    async executePrompt(prompt, agent, options) {
        options?.onStatus?.('opening', 'Opening Claude chat...');
        let opened = false;
        try {
            const commands = new Set(await vscode.commands.getCommands(true));
            const openCmd = ClaudeAdapter.OPEN_COMMANDS.find(c => commands.has(c));
            if (openCmd) {
                await vscode.commands.executeCommand(openCmd);
                opened = true;
            }
        }
        catch (err) {
            console.warn('[ClaudeAdapter] Failed to open Claude panel:', err?.message);
        }
        const reason = opened
            ? 'Claude opened, but it does not expose a supported API for automatic prompt submission.'
            : 'Claude does not expose a supported command for opening or submitting prompts automatically.';
        return this.clipboardFallback.copyPrompt(prompt, agent, 'vscode', reason, 'claude', 'Claude');
    }
}
exports.ClaudeAdapter = ClaudeAdapter;
//# sourceMappingURL=ClaudeAdapter.js.map