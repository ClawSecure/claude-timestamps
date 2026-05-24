import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { TranscriptWatcher } from './transcriptWatcher';
import { SessionViewProvider } from './sessionViewProvider';

let watcher: TranscriptWatcher | undefined;
let provider: SessionViewProvider | undefined;

export function activate(context: vscode.ExtensionContext) {
  console.log('Claude Timestamps: activating');

  const transcriptRoot = getTranscriptRoot();
  provider = new SessionViewProvider(context.extensionUri, transcriptRoot);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      'claudeTimestamps.sessionView',
      provider,
      { webviewOptions: { retainContextWhenHidden: true } }
    )
  );

  watcher = new TranscriptWatcher(transcriptRoot, (sessionId, entries) => {
    provider?.updateSession(sessionId, entries);
  });

  watcher.start();
  context.subscriptions.push({ dispose: () => watcher?.stop() });

  context.subscriptions.push(
    vscode.commands.registerCommand('claudeTimestamps.refresh', () => {
      watcher?.forceRefresh();
    }),
    vscode.commands.registerCommand('claudeTimestamps.clearFilter', () => {
      provider?.clearFilter();
    })
  );

  // Auto-detect current workspace session
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (cwd) {
    watcher.setWorkspaceFilter(cwd);
  }

  console.log('Claude Timestamps: active');
}

export function deactivate() {
  watcher?.stop();
}

function getTranscriptRoot(): string {
  const config = vscode.workspace.getConfiguration('claudeTimestamps');
  const override = config.get<string>('transcriptPath');
  if (override && override.length > 0) {
    return override;
  }
  return path.join(os.homedir(), '.claude', 'projects');
}
