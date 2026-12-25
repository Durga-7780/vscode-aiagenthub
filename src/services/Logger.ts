import * as vscode from 'vscode';

/**
 * Lightweight diagnostic logger backed by a VS Code OutputChannel when running
 * inside the Extension Host, with safe console fallback for unit tests.
 */
export class Logger {
    private static channel: vscode.OutputChannel | undefined;

    public static init(channelName = 'AI Agent Hub'): vscode.OutputChannel | undefined {
        try {
            if (!this.channel && typeof vscode.window?.createOutputChannel === 'function') {
                this.channel = vscode.window.createOutputChannel(channelName);
            }
        } catch {
            // Ignore in test environments without OutputChannel
        }
        return this.channel;
    }

    public static getChannel(): vscode.OutputChannel | undefined {
        return this.channel;
    }

    public static info(scope: string, message: string): void {
        this.write('INFO', scope, message);
    }

    public static warn(scope: string, message: string): void {
        this.write('WARN', scope, message);
    }

    public static error(scope: string, message: string): void {
        this.write('ERROR', scope, message);
    }

    public static show(preserveFocus = true): void {
        this.channel?.show(preserveFocus);
    }

    private static write(level: string, scope: string, message: string): void {
        const line = `[${new Date().toISOString()}] [${level}] [${scope}] ${message}`;
        if (this.channel) {
            this.channel.appendLine(line);
        }
        if (level === 'ERROR') {
            console.error(line);
        } else if (level === 'WARN') {
            console.warn(line);
        } else {
            console.log(line);
        }
    }
}
