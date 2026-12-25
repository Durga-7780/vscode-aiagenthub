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
exports.IdeDetectionService = void 0;
const vscode = __importStar(require("vscode"));
const VsCodeAdapter_1 = require("../adapters/vscode/VsCodeAdapter");
const CursorAdapter_1 = require("../adapters/cursor/CursorAdapter");
const AntigravityAdapter_1 = require("../adapters/antigravity/AntigravityAdapter");
const ClaudeAdapter_1 = require("../adapters/claude/ClaudeAdapter");
const ChatProviderService_1 = require("./ChatProviderService");
const ClipboardFallbackService_1 = require("./ClipboardFallbackService");
class IdeDetectionService {
    adapters;
    chatProviderService;
    clipboardFallback;
    constructor() {
        this.chatProviderService = new ChatProviderService_1.ChatProviderService();
        this.clipboardFallback = new ClipboardFallbackService_1.ClipboardFallbackService();
        this.adapters = [
            new VsCodeAdapter_1.VsCodeAdapter(this.chatProviderService, this.clipboardFallback),
            new CursorAdapter_1.CursorAdapter(this.clipboardFallback),
            new AntigravityAdapter_1.AntigravityAdapter(this.clipboardFallback),
            new ClaudeAdapter_1.ClaudeAdapter(this.clipboardFallback)
        ];
    }
    detectCurrentIde() {
        const appName = (vscode.env.appName || '').toLowerCase();
        const uriScheme = (vscode.env.uriScheme || '').toLowerCase();
        if (appName.includes('antigravity') || uriScheme.includes('antigravity')) {
            return 'antigravity';
        }
        if (appName.includes('cursor') || uriScheme.includes('cursor') || process.env.CURSOR_APP === 'true') {
            return 'cursor';
        }
        return 'vscode';
    }
    async detectEnvironment() {
        const currentIde = this.detectCurrentIde();
        const integrations = [];
        for (const adapter of this.adapters) {
            let isAvailable = false;
            try {
                isAvailable = await adapter.isAvailable();
            }
            catch (err) {
                console.warn(`Adapter ${adapter.id} availability check failed:`, err);
            }
            integrations.push({
                id: adapter.id,
                displayName: adapter.displayName,
                available: isAvailable
            });
        }
        return {
            ide: currentIde,
            appName: vscode.env.appName || currentIde,
            integrations
        };
    }
    getAdapter(id) {
        return this.adapters.find(a => a.id === id);
    }
    getActiveAdapter(overrideAdapterId) {
        if (overrideAdapterId) {
            const override = this.getAdapter(overrideAdapterId);
            if (override) {
                return override;
            }
        }
        const currentIde = this.detectCurrentIde();
        return this.getAdapter(currentIde) || this.getAdapter('vscode');
    }
    getAdapters() {
        return this.adapters;
    }
}
exports.IdeDetectionService = IdeDetectionService;
//# sourceMappingURL=IdeDetectionService.js.map