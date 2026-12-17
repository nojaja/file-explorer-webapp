import type { FileManager } from './file.js';
import type { router } from './router.js';

declare global {
  interface Window {
    app?: { setupEventListeners(): void };
    authConfig?: object;
    isAuthenticated?: boolean;
    rootPaths?: FileManager['rootPaths'];
    fileManager?: FileManager;
    router?: typeof router;
    selectRootPath(id: string): Promise<void>;
    changeDir(path: string): Promise<void>;
    deleteFile(path: string): Promise<void>;
    logout(): Promise<void>;
    updateLoginStatus(): Promise<void>;
    fetchFiles(path: string): Promise<void>;
    fetchRootPaths(): Promise<void>;
    updateUploadAreaVisibility(): void;
    handleUpload(files: FileList | File[]): Promise<void>;
  }
}
