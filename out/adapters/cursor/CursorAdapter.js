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
exports.CursorAdapter = void 0;
const vscode = __importStar(require("vscode"));
const ClipboardFallbackService_1 = require("../../services/ClipboardFallbackService");
const Logger_1 = require("../../services/Logger");
class CursorAdapter {
    clipboardFallback;
    id = 'cursor';
    displayName = 'Cursor';
    static CHAT_OPEN_COMMANDS = [
        'composer.newAgentChat',
        'aichat.newchataction',
        'workbench.action.chat.open'
    ];
    constructor(clipboardFallback = new ClipboardFallbackService_1.ClipboardFallbackService()) {
        this.clipboardFallback = clipboardFallback;
    }
    async isAvailable() {
        const appName = (vscode.env.appName || '').toLowerCase();
        const uriScheme = (vscode.env.uriScheme || '').toLowerCase();
        return appName.includes('cursor') || uriScheme.includes('cursor') || process.env.CURSOR_APP === 'true';
    }
    async activate() {
        Logger_1.Logger.info('CursorAdapter', `Activated (appName="${vscode.env.appName || ''}", uriScheme="${vscode.env.uriScheme || ''}")`);
    }
    async sendAgent(agent) {
        await this.executePrompt(agent.instructions || agent.description || agent.name, agent);
    }
    async sendPrompt(prompt) {
        const opened = await this.openNativeChat();
        await this.clipboardFallback.copyPrompt(prompt, { id: 'prompt', name: 'Prompt', description: '', version: '1.0.0' }, this.id, 'Direct prompt submission is not supported by public extension APIs in Cursor.', 'cursor', 'Cursor', Boolean(opened));
    }
    async executePrompt(prompt, agent, options) {
        options?.onStatus?.('opening', 'Opening Cursor chat...');
        const openedCommand = await this.openNativeChat();
        const reason = openedCommand
            ? `Opened Cursor chat (${openedCommand}), but Cursor does not provide a supported public extension API for automatic prompt submission.`
            : 'Cursor does not provide a supported public extension API for opening chat or submitting prompts automatically.';
        return this.clipboardFallback.copyPrompt(prompt, agent, this.id, reason, 'cursor', 'Cursor', Boolean(openedCommand));
    }
    async openNativeChat() {
        let commands;
        try {
            commands = new Set(await vscode.commands.getCommands(true));
        }
        catch (err) {
            Logger_1.Logger.warn('CursorAdapter', `getCommands failed: ${err?.message || String(err)}`);
            return undefined;
        }
        for (const cmd of CursorAdapter.CHAT_OPEN_COMMANDS) {
            if (!commands.has(cmd)) {
                continue;
            }
            try {
                Logger_1.Logger.info('CursorAdapter', `Invoking "${cmd}"...`);
                await vscode.commands.executeCommand(cmd);
                return cmd;
            }
            catch (err) {
                Logger_1.Logger.warn('CursorAdapter', `Command "${cmd}" failed: ${err?.message || String(err)}`);
            }
        }
        return undefined;
    }
}
exports.CursorAdapter = CursorAdapter;
//# sourceMappingURL=CursorAdapter.js.map