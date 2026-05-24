# Contributing to Claude Timestamps

Thank you for your interest in contributing to Claude Timestamps. This extension is part of the ClawSecure free developer tools collection.

## Reporting Issues

Use the GitHub issue templates for bug reports and feature requests. Please include:
- VS Code version and OS
- Claude Code version
- Steps to reproduce (for bugs)
- What you expected vs. what happened

## Development Setup

```bash
git clone https://github.com/ClawSecure/claude-timestamps.git
cd claude-timestamps
npm install
npm run compile
```

Press `F5` in VS Code to launch the Extension Development Host with the extension loaded.

To watch for changes during development:
```bash
npm run watch
```

## Code Structure

- `src/extension.ts` -- Entry point. Activates the extension, registers the sidebar provider and commands.
- `src/transcriptWatcher.ts` -- Reads and watches Claude Code JSONL transcript files. Parses all entry types (user, assistant, tool calls).
- `src/sessionViewProvider.ts` -- VS Code WebviewViewProvider. Renders the sidebar HTML/CSS/JS panel and handles message passing between the extension host and the webview.

## Submitting Pull Requests

1. Fork the repository
2. Create a branch (`git checkout -b feature/your-feature-name`)
3. Make your changes
4. Run `npm run compile` and verify no TypeScript errors
5. Open a pull request with a clear description of what changed and why

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
