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
exports.AgentItem = exports.AgentTreeProvider = void 0;
const vscode = __importStar(require("vscode"));
class AgentTreeProvider {
    registry;
    _onDidChangeTreeData = new vscode.EventEmitter();
    onDidChangeTreeData = this._onDidChangeTreeData.event;
    constructor(registry) {
        this.registry = registry;
    }
    refresh() {
        this._onDidChangeTreeData.fire();
    }
    getTreeItem(element) {
        return element;
    }
    getChildren(element) {
        if (element) {
            return Promise.resolve([]);
        }
        const dashboardItem = new vscode.TreeItem('Open Agents Dashboard', vscode.TreeItemCollapsibleState.None);
        dashboardItem.iconPath = new vscode.ThemeIcon('dashboard');
        dashboardItem.command = {
            command: 'aiAgentHub.open',
            title: 'Open Dashboard'
        };
        const agents = this.registry.getAll();
        const agentItems = agents.map(a => new AgentItem(a));
        return Promise.resolve([dashboardItem, ...agentItems]);
    }
}
exports.AgentTreeProvider = AgentTreeProvider;
class AgentItem extends vscode.TreeItem {
    agent;
    constructor(agent) {
        super(agent.name, vscode.TreeItemCollapsibleState.None);
        this.agent = agent;
        this.tooltip = `${this.agent.name} (v${this.agent.version})\n${this.agent.description || ''}`.trim();
        this.description = this.agent.category || this.agent.description;
        this.iconPath = new vscode.ThemeIcon('play-circle');
        this.command = {
            command: 'aiAgentHub.selectAgent',
            title: 'Select Agent',
            arguments: [this.agent.id]
        };
    }
}
exports.AgentItem = AgentItem;
//# sourceMappingURL=AgentTreeProvider.js.map