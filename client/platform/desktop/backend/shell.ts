/**
 * Helpers that hand links and paths to the operating system. These need Electron,
 * so only main process code may import this file, never anything cli.ts reaches.
 */
import npath from 'path';
import { spawn } from 'child_process';
import { shell } from 'electron';
import fs from 'fs-extra';

export async function openLink(url: string) {
  shell.openExternal(url);
}

/**
 * Open a file or folder in the system file manager.
 * Returns an empty string on success or an error message on failure.
 *
 * shell.openPath can hang indefinitely on Linux (never resolving its promise),
 * which breaks ipcMain.handle callers. Files use showItemInFolder; directories
 * use a detached platform opener so the IPC handler always replies promptly.
 */
export async function openPathInFileManager(targetPath: string): Promise<string> {
  if (!targetPath?.trim()) {
    return 'No path specified';
  }
  const resolved = npath.resolve(targetPath.trim());
  if (!(await fs.pathExists(resolved))) {
    return `Path does not exist: ${resolved}`;
  }

  const stat = await fs.stat(resolved);
  if (stat.isFile()) {
    shell.showItemInFolder(resolved);
    return '';
  }

  if (process.platform === 'linux') {
    spawn('xdg-open', [resolved], { detached: true, stdio: 'ignore' }).unref();
    return '';
  }
  if (process.platform === 'win32') {
    spawn('explorer', [resolved], { detached: true, stdio: 'ignore' }).unref();
    return '';
  }
  if (process.platform === 'darwin') {
    spawn('open', [resolved], { detached: true, stdio: 'ignore' }).unref();
    return '';
  }

  return shell.openPath(resolved);
}
