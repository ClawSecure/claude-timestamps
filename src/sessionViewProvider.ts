import * as vscode from 'vscode';
import { Session, MessageEntry } from './transcriptWatcher';

export class SessionViewProvider implements vscode.WebviewViewProvider {
  private _view?: vscode.WebviewView;
  private sessions: Map<string, Session> = new Map();
  private activeSessionId?: string;
  private extensionUri: vscode.Uri;
  private transcriptRoot: string;
  private filterCwd?: string;

  constructor(extensionUri: vscode.Uri, transcriptRoot: string) {
    this.extensionUri = extensionUri;
    this.transcriptRoot = transcriptRoot;
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ) {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri]
    };

    webviewView.webview.html = this.getHtml();

    webviewView.webview.onDidReceiveMessage(msg => {
      switch (msg.command) {
        case 'selectSession':
          this.activeSessionId = msg.sessionId;
          this.pushSession(msg.sessionId);
          break;
        case 'ready':
          this.pushSessionList();
          if (this.activeSessionId) {
            this.pushSession(this.activeSessionId);
          }
          break;
        case 'filterWorkspace':
          this.filterCwd = msg.cwd || undefined;
          this.pushSessionList();
          break;
      }
    });
  }

  updateSession(sessionId: string, session: Session) {
    this.sessions.set(sessionId, session);

    // Auto-select most recent session if none selected
    if (!this.activeSessionId) {
      this.activeSessionId = sessionId;
    }

    this.pushSessionList();

    if (this.activeSessionId === sessionId) {
      this.pushSession(sessionId);
    }
  }

  clearFilter() {
    this.filterCwd = undefined;
    this.pushSessionList();
  }

  private pushSessionList() {
    if (!this._view) { return; }
    const list = Array.from(this.sessions.values())
      .filter(s => !this.filterCwd || !s.cwd || s.cwd.startsWith(this.filterCwd))
      .sort((a, b) => b.lastTime.localeCompare(a.lastTime))
      .slice(0, 50) // cap at 50 sessions in sidebar
      .map(s => ({
        id: s.id,
        title: s.title || s.id.substring(0, 8),
        cwd: s.cwd ? s.cwd.split('/').pop() : '',
        lastTime: s.lastTime,
        messageCount: s.entries.length
      }));

    this._view.webview.postMessage({
      command: 'sessionList',
      sessions: list,
      activeId: this.activeSessionId
    });
  }

  private pushSession(sessionId: string) {
    if (!this._view) { return; }
    const session = this.sessions.get(sessionId);
    if (!session) { return; }

    const config = vscode.workspace.getConfiguration('claudeTimestamps');
    const showTools = config.get<boolean>('showToolCalls', true);
    const maxMessages = config.get<number>('maxMessages', 500);
    const tsFormat = config.get<string>('timestampFormat', 'both');

    const entries = session.entries
      .filter(e => showTools || (e.type !== 'tool_use'))
      .slice(maxMessages > 0 ? -maxMessages : 0);

    this._view.webview.postMessage({
      command: 'showSession',
      sessionId,
      title: session.title,
      cwd: session.cwd,
      startTime: session.startTime,
      entries: entries.map(e => ({
        id: e.id,
        type: e.type,
        timestamp: e.timestamp,
        text: e.text,
        toolName: e.toolName,
        toolInput: e.toolInput,
        toolCalls: (e as any).toolCalls || [],
        model: e.model
      })),
      tsFormat
    });
  }

  private getHtml(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Claude Timestamps</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-sideBar-background);
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    /* ---- Top bar ---- */
    .topbar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border);
      background: var(--vscode-sideBarSectionHeader-background);
      flex-shrink: 0;
    }

    .topbar input {
      flex: 1;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border);
      border-radius: 3px;
      padding: 3px 6px;
      font-size: 11px;
      outline: none;
    }

    .topbar input:focus {
      border-color: var(--vscode-focusBorder);
    }

    .btn-icon {
      background: none;
      border: none;
      color: var(--vscode-icon-foreground);
      cursor: pointer;
      padding: 2px 4px;
      border-radius: 3px;
      font-size: 14px;
      line-height: 1;
      opacity: 0.7;
    }
    .btn-icon:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground); }

    /* ---- Layout: left session list + right message area ---- */
    .main {
      display: flex;
      flex: 1;
      overflow: hidden;
    }

    /* ---- Session list ---- */
    .session-list {
      width: 140px;
      flex-shrink: 0;
      overflow-y: auto;
      border-right: 1px solid var(--vscode-sideBarSectionHeader-border);
      background: var(--vscode-sideBar-background);
    }

    .session-item {
      padding: 6px 8px;
      cursor: pointer;
      border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, #333);
      transition: background 0.1s;
    }
    .session-item:hover { background: var(--vscode-list-hoverBackground); }
    .session-item.active { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }

    .session-title {
      font-size: 10px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .session-meta {
      font-size: 9px;
      opacity: 0.6;
      margin-top: 2px;
    }

    /* ---- Message area ---- */
    .message-area {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .session-header {
      padding: 5px 8px;
      border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border);
      background: var(--vscode-sideBarSectionHeader-background);
      flex-shrink: 0;
    }

    .session-header-title {
      font-size: 10px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .session-header-cwd {
      font-size: 9px;
      opacity: 0.5;
      font-family: var(--vscode-editor-font-family);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .messages {
      flex: 1;
      overflow-y: auto;
      padding: 4px 0;
    }

    /* ---- Message entries ---- */
    .entry {
      padding: 5px 8px;
      border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128,128,128,0.1));
    }

    .entry-header {
      display: flex;
      align-items: baseline;
      gap: 5px;
      margin-bottom: 3px;
    }

    .role-badge {
      font-size: 9px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      flex-shrink: 0;
      padding: 1px 4px;
      border-radius: 2px;
    }

    .role-user { background: #1e4976; color: #7ec8ff; }
    .role-assistant { background: #1a3d2b; color: #6ee7a0; }
    .role-tool { background: #3d2b0a; color: #e7b96e; }

    .timestamp {
      font-size: 11px;
      font-weight: 600;
      color: #ff4444;
      font-family: var(--vscode-editor-font-family);
      flex-shrink: 0;
    }

    .timestamp-rel {
      font-size: 10px;
      color: #ff7777;
      font-style: italic;
    }

    .entry-text {
      font-size: 11px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
      opacity: 0.9;
    }

    .entry-text.truncated {
      max-height: 120px;
      overflow: hidden;
      position: relative;
    }

    .entry-text.truncated::after {
      content: '';
      position: absolute;
      bottom: 0; left: 0; right: 0;
      height: 24px;
      background: linear-gradient(transparent, var(--vscode-sideBar-background));
    }

    .expand-btn {
      font-size: 9px;
      color: var(--vscode-textLink-foreground);
      cursor: pointer;
      background: none;
      border: none;
      padding: 0;
      margin-top: 2px;
      display: block;
    }
    .expand-btn:hover { text-decoration: underline; }

    /* Tool calls */
    .tool-calls {
      margin-top: 4px;
    }

    .tool-call {
      display: flex;
      align-items: baseline;
      gap: 4px;
      font-size: 10px;
      padding: 2px 5px;
      margin-top: 2px;
      border-radius: 3px;
      background: rgba(255,165,0,0.08);
      border-left: 2px solid rgba(255,165,0,0.4);
    }

    .tool-name {
      font-weight: 600;
      color: #e7b96e;
      font-family: var(--vscode-editor-font-family);
    }

    .tool-input {
      opacity: 0.5;
      font-family: var(--vscode-editor-font-family);
      font-size: 9px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 180px;
    }

    /* Empty state */
    .empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      height: 100%;
      opacity: 0.4;
      font-size: 11px;
      text-align: center;
      padding: 20px;
      gap: 8px;
    }

    .empty-icon { font-size: 28px; }

    /* Scrollbar styling */
    ::-webkit-scrollbar { width: 4px; height: 4px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: rgba(128,128,128,0.3); border-radius: 2px; }
    ::-webkit-scrollbar-thumb:hover { background: rgba(128,128,128,0.5); }
  </style>
</head>
<body>

<div class="topbar">
  <input type="text" id="search" placeholder="Search messages..." oninput="onSearch(this.value)">
  <button class="btn-icon" onclick="refresh()" title="Refresh">↺</button>
</div>

<div class="main">
  <div class="session-list" id="sessionList">
    <div class="empty">
      <div class="empty-icon">⌛</div>
      <div>Loading sessions...</div>
    </div>
  </div>

  <div class="message-area">
    <div class="session-header" id="sessionHeader" style="display:none">
      <div class="session-header-title" id="sessionHeaderTitle"></div>
      <div class="session-header-cwd" id="sessionHeaderCwd"></div>
    </div>

    <div class="messages" id="messages">
      <div class="empty">
        <div class="empty-icon">💬</div>
        <div>Select a session to view its transcript</div>
      </div>
    </div>
  </div>
</div>

<script>
  const vscode = acquireVsCodeApi();
  let allEntries = [];
  let currentSearch = '';
  let currentSessionId = null;
  let tsFormat = 'both';
  let sessionStartTime = null;

  // Tell extension we're ready
  vscode.postMessage({ command: 'ready' });

  window.addEventListener('message', event => {
    const msg = event.data;
    switch (msg.command) {
      case 'sessionList':
        renderSessionList(msg.sessions, msg.activeId);
        break;
      case 'showSession':
        currentSessionId = msg.sessionId;
        tsFormat = msg.tsFormat || 'both';
        sessionStartTime = msg.startTime;
        allEntries = msg.entries;
        updateSessionHeader(msg.title, msg.cwd);
        renderMessages(filterEntries(allEntries));
        break;
    }
  });

  function renderSessionList(sessions, activeId) {
    const el = document.getElementById('sessionList');
    if (!sessions || sessions.length === 0) {
      el.innerHTML = '<div class="empty"><div class="empty-icon">📂</div><div>No sessions found</div></div>';
      return;
    }

    el.innerHTML = sessions.map(s => {
      const active = s.id === activeId ? 'active' : '';
      const dt = s.lastTime ? formatTimestamp(s.lastTime, 'relative') : '';
      return \`<div class="session-item \${active}" onclick="selectSession('\${s.id}')">
        <div class="session-title" title="\${escHtml(s.title)}">\${escHtml(s.title)}</div>
        <div class="session-meta">\${s.messageCount} msgs &middot; \${dt}</div>
        \${s.cwd ? \`<div class="session-meta" title="\${escHtml(s.cwd)}">\${escHtml(s.cwd)}</div>\` : ''}
      </div>\`;
    }).join('');
  }

  function updateSessionHeader(title, cwd) {
    const header = document.getElementById('sessionHeader');
    header.style.display = 'block';
    document.getElementById('sessionHeaderTitle').textContent = title || 'Session';
    document.getElementById('sessionHeaderCwd').textContent = cwd || '';
  }

  function filterEntries(entries) {
    if (!currentSearch) { return entries; }
    const q = currentSearch.toLowerCase();
    return entries.filter(e =>
      (e.text && e.text.toLowerCase().includes(q)) ||
      (e.toolName && e.toolName.toLowerCase().includes(q))
    );
  }

  function renderMessages(entries) {
    const el = document.getElementById('messages');
    if (!entries || entries.length === 0) {
      el.innerHTML = '<div class="empty"><div class="empty-icon">🔍</div><div>No messages found</div></div>';
      return;
    }

    el.innerHTML = entries.map((e, i) => renderEntry(e, i)).join('');

    // Scroll to bottom
    el.scrollTop = el.scrollHeight;
  }

  function renderEntry(e, i) {
    const roleLabel = e.type === 'user' ? 'You' : e.type === 'assistant' ? 'Claude' : e.toolName || 'Tool';
    const roleClass = e.type === 'user' ? 'role-user' : e.type === 'assistant' ? 'role-assistant' : 'role-tool';

    let tsHtml = '';
    if (e.timestamp) {
      const abs = formatTimestamp(e.timestamp, 'absolute');
      const rel = formatTimestamp(e.timestamp, 'relative');
      if (tsFormat === 'absolute') {
        tsHtml = \`<span class="timestamp">\${abs}</span>\`;
      } else if (tsFormat === 'relative') {
        tsHtml = \`<span class="timestamp">\${rel}</span>\`;
      } else {
        tsHtml = \`<span class="timestamp">\${abs}</span><span class="timestamp-rel">(\${rel})</span>\`;
      }
    }

    // Message text (truncate if long)
    let textHtml = '';
    const TRUNCATE_LEN = 400;
    if (e.type !== 'tool_use') {
      const text = e.text || '';
      const isTruncated = text.length > TRUNCATE_LEN;
      const displayText = escHtml(isTruncated ? text.substring(0, TRUNCATE_LEN) + '...' : text);
      textHtml = \`<div class="entry-text\${isTruncated ? ' truncated' : ''}" id="et-\${i}">\${displayText}</div>\`;
      if (isTruncated) {
        textHtml += \`<button class="expand-btn" onclick="expand(\${i}, this)" data-full="\${escHtmlAttr(text)}">Show more</button>\`;
      }
    }

    // Tool calls inline under assistant message
    let toolCallsHtml = '';
    if (e.toolCalls && e.toolCalls.length > 0) {
      toolCallsHtml = '<div class="tool-calls">' + e.toolCalls.map(t =>
        \`<div class="tool-call">
          <span class="tool-name">\${escHtml(t.toolName || t.text)}</span>
          \${t.toolInput ? \`<span class="tool-input">\${escHtml(t.toolInput)}</span>\` : ''}
        </div>\`
      ).join('') + '</div>';
    }

    // Standalone tool_use entry
    if (e.type === 'tool_use') {
      return \`<div class="entry">
        <div class="entry-header">
          <span class="role-badge \${roleClass}">\${escHtml(roleLabel)}</span>
          \${tsHtml}
        </div>
        <div class="tool-call" style="margin-top:0;border-left:none;background:none;">
          <span class="tool-name">\${escHtml(e.toolName || e.text)}</span>
          \${e.toolInput ? \`<span class="tool-input">\${escHtml(e.toolInput)}</span>\` : ''}
        </div>
      </div>\`;
    }

    return \`<div class="entry">
      <div class="entry-header">
        <span class="role-badge \${roleClass}">\${escHtml(roleLabel)}</span>
        \${tsHtml}
      </div>
      \${textHtml}
      \${toolCallsHtml}
    </div>\`;
  }

  function expand(i, btn) {
    const el = document.getElementById('et-' + i);
    el.textContent = btn.dataset.full;
    el.classList.remove('truncated');
    btn.remove();
  }

  function selectSession(id) {
    vscode.postMessage({ command: 'selectSession', sessionId: id });
  }

  function refresh() {
    vscode.postMessage({ command: 'ready' });
  }

  function onSearch(val) {
    currentSearch = val;
    renderMessages(filterEntries(allEntries));
  }

  // Timestamp formatting
  function formatTimestamp(iso, mode) {
    if (!iso) { return ''; }
    const d = new Date(iso);
    if (isNaN(d.getTime())) { return iso; }

    if (mode === 'absolute') {
      return d.toLocaleString([], {
        month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
    }

    // Relative
    const now = Date.now();
    const diff = now - d.getTime();
    const sec = Math.floor(diff / 1000);
    const min = Math.floor(sec / 60);
    const hr = Math.floor(min / 60);
    const day = Math.floor(hr / 24);

    if (sec < 60) { return 'just now'; }
    if (min < 60) { return min + 'm ago'; }
    if (hr < 24) { return hr + 'h ago'; }
    if (day < 7) { return day + 'd ago'; }
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function escHtml(str) {
    if (!str) { return ''; }
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escHtmlAttr(str) {
    return escHtml(str).replace(/'/g, '&#39;');
  }
</script>
</body>
</html>`;
  }
}
