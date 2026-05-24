import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export interface MessageEntry {
  id: string;
  type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
  timestamp: string;
  text: string;
  toolName?: string;
  toolInput?: string;
  model?: string;
  sessionId: string;
  cwd?: string;
}

export interface Session {
  id: string;
  title: string;
  cwd: string;
  startTime: string;
  lastTime: string;
  entries: MessageEntry[];
  filePath: string;
}

type UpdateCallback = (sessionId: string, session: Session) => void;

export class TranscriptWatcher {
  private transcriptRoot: string;
  private callback: UpdateCallback;
  private watchers: Map<string, fs.FSWatcher> = new Map();
  private sessions: Map<string, Session> = new Map();
  private dirWatcher: fs.FSWatcher | undefined;
  private workspaceFilter: string | undefined;
  private filePositions: Map<string, number> = new Map();

  constructor(transcriptRoot: string, callback: UpdateCallback) {
    this.transcriptRoot = transcriptRoot;
    this.callback = callback;
  }

  setWorkspaceFilter(cwd: string) {
    this.workspaceFilter = cwd;
    // Re-emit all loaded sessions matching this workspace
    for (const [id, session] of this.sessions) {
      if (this.matchesWorkspace(session)) {
        this.callback(id, session);
      }
    }
  }

  start() {
    if (!fs.existsSync(this.transcriptRoot)) {
      console.warn(`Claude Timestamps: transcript root not found: ${this.transcriptRoot}`);
      return;
    }

    // Initial load of all existing sessions
    this.loadAllSessions();

    // Watch for new .jsonl files appearing
    this.dirWatcher = fs.watch(this.transcriptRoot, (event, filename) => {
      if (filename && filename.endsWith('.jsonl')) {
        const filePath = path.join(this.transcriptRoot, filename);
        const sessionId = filename.replace('.jsonl', '');
        setTimeout(() => this.loadOrUpdateSession(sessionId, filePath), 100);
      }
    });
  }

  stop() {
    this.dirWatcher?.close();
    for (const w of this.watchers.values()) {
      w.close();
    }
    this.watchers.clear();
  }

  forceRefresh() {
    this.sessions.clear();
    this.filePositions.clear();
    for (const w of this.watchers.values()) {
      w.close();
    }
    this.watchers.clear();
    this.loadAllSessions();
  }

  private loadAllSessions() {
    if (!fs.existsSync(this.transcriptRoot)) { return; }

    // Load all project subdirectories
    const entries = fs.readdirSync(this.transcriptRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const projectDir = path.join(this.transcriptRoot, entry.name);
        this.loadSessionsFromDir(projectDir);
      } else if (entry.name.endsWith('.jsonl')) {
        // Flat layout (some older versions)
        const filePath = path.join(this.transcriptRoot, entry.name);
        const sessionId = entry.name.replace('.jsonl', '');
        this.loadOrUpdateSession(sessionId, filePath);
      }
    }
  }

  private loadSessionsFromDir(dir: string) {
    if (!fs.existsSync(dir)) { return; }
    const files = fs.readdirSync(dir);
    for (const f of files) {
      if (f.endsWith('.jsonl')) {
        const filePath = path.join(dir, f);
        const sessionId = f.replace('.jsonl', '');
        this.loadOrUpdateSession(sessionId, filePath);
      }
    }
  }

  private loadOrUpdateSession(sessionId: string, filePath: string) {
    if (!fs.existsSync(filePath)) { return; }

    const existing = this.sessions.get(sessionId);
    const startPos = this.filePositions.get(filePath) || 0;

    try {
      const stat = fs.statSync(filePath);
      if (stat.size === 0) { return; }

      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.split('\n').filter(l => l.trim().length > 0);

      const session: Session = existing || {
        id: sessionId,
        title: sessionId.substring(0, 8),
        cwd: '',
        startTime: '',
        lastTime: '',
        entries: [],
        filePath
      };

      // Parse all lines (full parse on first load, incremental otherwise)
      const parseFrom = existing ? startPos : 0;
      let newEntries = 0;

      for (let i = parseFrom; i < lines.length; i++) {
        const entry = this.parseLine(lines[i], sessionId);
        if (!entry) { continue; }

        // Extract metadata
        if (entry.type === 'system') {
          if ((entry as any).isTitle) {
            session.title = entry.text;
          }
          if ((entry as any).isCwd && entry.cwd) {
            session.cwd = entry.cwd;
          }
          continue;
        }

        session.entries.push(entry);
        newEntries++;

        if (!session.startTime || entry.timestamp < session.startTime) {
          session.startTime = entry.timestamp;
        }
        if (!session.lastTime || entry.timestamp > session.lastTime) {
          session.lastTime = entry.timestamp;
        }
      }

      this.filePositions.set(filePath, lines.length);
      this.sessions.set(sessionId, session);

      if (newEntries > 0 || !existing) {
        if (this.matchesWorkspace(session)) {
          this.callback(sessionId, session);
        }
      }

      // Watch for changes if not already watching
      if (!this.watchers.has(filePath)) {
        const w = fs.watch(filePath, () => {
          this.loadOrUpdateSession(sessionId, filePath);
        });
        this.watchers.set(filePath, w);
      }

    } catch (e) {
      console.error(`Claude Timestamps: error reading ${filePath}:`, e);
    }
  }

  private parseLine(line: string, sessionId: string): MessageEntry | null {
    let obj: any;
    try {
      obj = JSON.parse(line);
    } catch {
      return null;
    }

    // Session title
    if (obj.type === 'ai-title' && obj.aiTitle) {
      return {
        id: `title-${sessionId}`,
        type: 'system',
        timestamp: '',
        text: obj.aiTitle,
        sessionId,
        isTitle: true
      } as any;
    }

    // User message
    if (obj.type === 'user' && obj.message?.role === 'user') {
      const text = this.extractText(obj.message.content);
      if (!text) { return null; }
      return {
        id: obj.uuid || `u-${Math.random()}`,
        type: 'user',
        timestamp: obj.timestamp || '',
        text,
        sessionId,
        cwd: obj.cwd
      };
    }

    // Assistant message
    if (obj.type === 'assistant' && obj.message?.role === 'assistant') {
      const content = obj.message.content;
      if (!Array.isArray(content)) { return null; }

      const entries: MessageEntry[] = [];

      for (const block of content) {
        if (block.type === 'text' && block.text?.trim()) {
          entries.push({
            id: `${obj.uuid}-text`,
            type: 'assistant',
            timestamp: obj.timestamp || '',
            text: block.text,
            model: obj.message.model,
            sessionId,
            cwd: obj.cwd
          });
        } else if (block.type === 'tool_use') {
          let inputStr = '';
          if (block.input) {
            try {
              inputStr = JSON.stringify(block.input, null, 0);
              // Truncate long inputs
              if (inputStr.length > 200) {
                inputStr = inputStr.substring(0, 200) + '...';
              }
            } catch { inputStr = ''; }
          }
          entries.push({
            id: `${obj.uuid}-tool-${block.id}`,
            type: 'tool_use',
            timestamp: obj.timestamp || '',
            text: block.name,
            toolName: block.name,
            toolInput: inputStr,
            sessionId,
            cwd: obj.cwd
          });
        }
      }

      // Return composite -- we store first text, tool calls separately
      // But we can only return one -- batch them by returning the first text
      // and appending tool uses as sub-entries
      if (entries.length === 0) { return null; }

      // Combine text + tools into single entry with full content
      const textEntry = entries.find(e => e.type === 'assistant');
      const toolEntries = entries.filter(e => e.type === 'tool_use');

      if (textEntry) {
        (textEntry as any).toolCalls = toolEntries;
        return textEntry;
      }
      return toolEntries[0] || null;
    }

    return null;
  }

  private extractText(content: any): string {
    if (typeof content === 'string') { return content; }
    if (!Array.isArray(content)) { return ''; }
    const parts: string[] = [];
    for (const block of content) {
      if (block.type === 'text' && block.text) {
        parts.push(block.text);
      }
    }
    return parts.join('\n').trim();
  }

  private matchesWorkspace(session: Session): boolean {
    if (!this.workspaceFilter) { return true; }
    if (!session.cwd) { return true; }
    return session.cwd.startsWith(this.workspaceFilter);
  }

  getAllSessions(): Session[] {
    return Array.from(this.sessions.values())
      .filter(s => this.matchesWorkspace(s))
      .sort((a, b) => b.lastTime.localeCompare(a.lastTime));
  }
}
