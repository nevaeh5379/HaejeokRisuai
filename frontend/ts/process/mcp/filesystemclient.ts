import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import type { JsonObject } from "@risuai/protocol/json.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { FILE_SYSTEM_TOOLS } from "./filesystemTools";
import {
  noDirectoryResult,
  parseSearchFilesArgs,
  readBooleanField,
  readNumberField,
  readStringField,
  type SearchFilesArgs,
} from "./filesystemArgs";

declare global {
  interface Window {
    showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
  }
}

type SearchTreeOptions = {
  pattern?: string;
  content?: string;
  maxDepth: number;
  caseSensitive: boolean;
  results: string[];
};

type TreeBuildOptions = {
  maxDepth: number;
  showHidden: boolean;
  tree: string[];
};

type FileEntry = {
  path: string;
  name: string;
};

export class FileSystemClient extends MCPClientLike {
  private directoryHandle: FileSystemDirectoryHandle | null = null;
  private initialized: boolean = false;

  constructor() {
    super("internal:fs");
    this.serverInfo.serverInfo.name = "File System Access MCP";
    this.serverInfo.serverInfo.version = "1.0.0";
    this.serverInfo.instructions =
      "FProvides file system access using the File System Access API";
  }

  async checkHandshake() {
    if (!this.initialized) {
      await this.initializeDirectory();
      this.initialized = true;
    }
    return this.serverInfo;
  }

  private async initializeDirectory(): Promise<void> {
    if (!("showDirectoryPicker" in window)) {
      throw new Error(
        "File System Access API is not supported in this browser. Please use a compatible browser like Chrome or Edge.",
      );
    }

    try {
      const picker = window.showDirectoryPicker;
      if (!picker) {
        throw new Error("Directory selection was cancelled or failed.");
      }
      this.directoryHandle = await picker.call(window);

      console.log(
        `FileSystemClient: Selected directory: ${this.directoryHandle.name}`,
      );
    } catch (error) {
      throw new Error(
        "Directory selection cancelled or failed. Please try again.",
        { cause: error },
      );
    }
  }

  getToolList(): Promise<MCPTool[]> {
    return Promise.resolve([...FILE_SYSTEM_TOOLS]);
  }

  private getToolHandlers(): Record<
    string,
    ((args: JsonObject) => Promise<RPCToolCallContent[]>) | undefined
  > {
    return {
      fs_read_file: (args) =>
        this.readFile(readStringField(args, "path") ?? ""),
      fs_write_file: (args) =>
        this.writeFile(
          readStringField(args, "path") ?? "",
          readStringField(args, "content") ?? "",
        ),
      fs_list_directory: (args) =>
        this.listDirectory(readStringField(args, "path") || ""),
      fs_create_directory: (args) =>
        this.createDirectory(readStringField(args, "path") ?? ""),
      fs_delete_file: (args) =>
        this.deleteFile(readStringField(args, "path") ?? ""),
      fs_search_files: (args) => this.searchFiles(parseSearchFilesArgs(args)),
      fs_copy_file: (args) =>
        this.copyFile(
          readStringField(args, "source") ?? "",
          readStringField(args, "destination") ?? "",
        ),
      fs_move_file: (args) =>
        this.moveFile(
          readStringField(args, "source") ?? "",
          readStringField(args, "destination") ?? "",
        ),
      fs_get_file_info: (args) =>
        this.getFileInfo(readStringField(args, "path") ?? ""),
      fs_find_duplicates: (args) =>
        this.findDuplicates(
          readStringField(args, "path") || "",
          readBooleanField(args, "byContent") || false,
        ),
      fs_tree_view: (args) =>
        this.getTreeView(
          readStringField(args, "path") || "",
          readNumberField(args, "maxDepth") || 5,
          readBooleanField(args, "showHidden") || false,
        ),
    };
  }

  async callTool(
    toolName: string,
    args: unknown,
  ): Promise<RPCToolCallContent[]> {
    try {
      const obj = parseJsonObject(args) ?? {};
      const handler = this.getToolHandlers()[toolName];
      if (!handler) {
        return [
          {
            type: "text",
            text: `Unknown tool: ${toolName}`,
          },
        ];
      }
      return await handler(obj);
    } catch (error) {
      return [
        {
          type: "text",
          text: `Error: ${error instanceof Error ? error.message : String(error)}`,
        },
      ];
    }
  }

  private async readFile(path: string): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return noDirectoryResult();
    }

    const fileHandle = await this.getFileHandle(path);
    const file = await fileHandle.getFile();

    // Check file size
    if (file.size === 0) {
      return [
        {
          type: "text",
          text: "File is empty",
        },
      ];
    }

    // Automatic limits based on file type
    const maxTextLimit = 100000; // 100KB for text/code files
    const maxImageLimit = 5 * 1024 * 1024; // 5MB for images

    if (file.name.endsWith(".pdf")) {
      return await this.readFileAsPDF(file);
    }

    // Auto-detect encoding
    const encoding = this.detectFileEncoding(file);

    try {
      if (encoding === "base64") {
        return await this.readFileAsBase64(file, 0, maxImageLimit);
      }
      return await this.readFileAsText(file, 0, maxTextLimit);
    } catch (error) {
      return [
        {
          type: "text",
          text: `Error reading file: ${error instanceof Error ? error.message : String(error)}. Only text/code files and images are supported.`,
        },
      ];
    }
  }

  private async readFileAsPDF(
    file: File,
  ): Promise<RPCToolCallContent[]> {
    const { convertPdfToImages } =
      await import("src/ts/process/dynamicutils/pdf.js");
    const pdfBuffer = await file.arrayBuffer();
    const images = await convertPdfToImages(pdfBuffer, {
      scale: 1.5,
      format: "jpeg",
      quality: 0.8,
    });
    if (images.length === 0) {
      return [
        {
          type: "text",
          text: "No images extracted from PDF",
        },
      ];
    }

    const result: RPCToolCallContent[] = [];
    for (const image of images) {
      result.push({
        type: "image",
        data: image,
        mimeType: "image/jpeg",
      });
    }

    return result;
  }

  private detectFileEncoding(file: File): string {
    const mimeType = file.type.toLowerCase();
    const fileName = file.name.toLowerCase();

    // Image types we support
    const imageTypes = ["image/"];
    const imageExtensions = [
      ".jpg",
      ".jpeg",
      ".png",
      ".gif",
      ".bmp",
      ".webp",
      ".svg",
      ".ico",
    ];

    // Check if it's an image
    if (
      imageTypes.some((type) => mimeType.startsWith(type)) ||
      imageExtensions.some((ext) => fileName.endsWith(ext))
    ) {
      return "base64";
    }

    // Everything else is treated as text (includes code files like .js, .json, .html, .css, .md, etc.)
    return "text";
  }

  private async readFileAsText(
    file: File,
    offset: number,
    limit: number,
  ): Promise<RPCToolCallContent[]> {
    let content: string;

    if (offset === 0 && file.size <= limit)
    // Read entire file
    {
      content = await file.text();
    } else {
      // Read partial file
      const endOffset = Math.min(offset + limit, file.size);
      const slice = file.slice(offset, endOffset);
      content = await slice.text();
    }

    // Check if content was truncated
    const wasTruncated = offset + content.length < file.size;
    const info: string[] = [];

    if (offset > 0) info.push(`Reading from byte ${offset}`);

    if (wasTruncated) {
      info.push(
        `Content truncated (showing ${content.length} of ${file.size - offset} remaining bytes)`,
      );
    }

    const result =
      info.length > 0 ? `${info.join(", ")}\n\n${content}` : content;

    return [
      {
        type: "text",
        text: result,
      },
    ];
  }

  private async readFileAsBase64(
    file: File,
    offset: number,
    limit: number,
  ): Promise<RPCToolCallContent[]> {
    let arrayBuffer: ArrayBuffer;

    if (offset === 0 && file.size <= limit)
    // Read entire file
    {
      arrayBuffer = await file.arrayBuffer();
    } else {
      // Read partial file
      const endOffset = Math.min(offset + limit, file.size);
      const slice = file.slice(offset, endOffset);
      arrayBuffer = await slice.arrayBuffer();
    }

    // Convert to base64
    const uint8Array = new Uint8Array(arrayBuffer);
    const base64 = btoa(String.fromCharCode(...uint8Array));

    // Check if content was truncated
    const wasTruncated = offset + arrayBuffer.byteLength < file.size;
    const info: string[] = [
      `File type: ${file.type || "unknown"}`,
      `Size: ${this.formatBytes(file.size)}`,
    ];

    if (offset > 0) info.push(`Reading from byte ${offset}`);

    if (wasTruncated) {
      info.push(
        `Content truncated (showing ${arrayBuffer.byteLength} of ${file.size - offset} remaining bytes)`,
      );
    }

    return [
      {
        type: "image",
        data: base64,
        mimeType: file.type || "application/octet-stream",
      },
    ];
  }

  private async writeFile(
    path: string,
    content: string,
  ): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return [
        {
          type: "text",
          text: "No directory selected. Use fs_select_directory first.",
        },
      ];
    }

    const fileHandle = await this.getFileHandle(path, true);
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();

    return [
      {
        type: "text",
        text: `Successfully wrote ${content.length} characters to ${path}`,
      },
    ];
  }

  private async listDirectory(path: string): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return [
        {
          type: "text",
          text: "No directory selected. Use fs_select_directory first.",
        },
      ];
    }

    const dirHandle = path
      ? await this.getDirectoryHandle(path)
      : this.directoryHandle;
    const entries: string[] = [];

    for await (const [name, handle] of dirHandle.entries()) {
      const type = handle.kind === "directory" ? "[DIR]" : "[FILE]";
      entries.push(`${type} ${name}`);
    }

    return [
      {
        type: "text",
        text: entries.length > 0 ? entries.join("\n") : "Directory is empty",
      },
    ];
  }

  private async createDirectory(path: string): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return [
        {
          type: "text",
          text: "No directory selected. Use fs_select_directory first.",
        },
      ];
    }

    await this.getDirectoryHandle(path, true);

    return [
      {
        type: "text",
        text: `Successfully created directory: ${path}`,
      },
    ];
  }

  private splitPath(path: string): { parts: string[]; fileName: string } {
    const parts = path.split("/").filter((part) => part.length > 0);
    const fileName = parts.pop();
    if (!fileName) throw new Error(`Invalid path: ${path}`);
    return { parts, fileName };
  }

  private async deleteFile(path: string): Promise<RPCToolCallContent[]> {
    const root = this.directoryHandle;
    if (!root) {
      return [
        {
          type: "text",
          text: "No directory selected. Use fs_select_directory first.",
        },
      ];
    }

    const { parts, fileName } = this.splitPath(path);
    let currentDir = root;
    for (const part of parts) {
      currentDir = await currentDir.getDirectoryHandle(part);
    }

    await currentDir.removeEntry(fileName);

    return [
      {
        type: "text",
        text: `Successfully deleted: ${path}`,
      },
    ];
  }

  private async getFileHandle(
    path: string,
    create = false,
  ): Promise<FileSystemFileHandle> {
    const { parts, fileName } = this.splitPath(path);
    const root = this.directoryHandle;
    if (!root) {
      throw new Error("No directory selected. Use fs_select_directory first.");
    }

    let currentDir = root;
    for (const part of parts) {
      currentDir = await currentDir.getDirectoryHandle(part, { create });
    }

    return await currentDir.getFileHandle(fileName, { create });
  }

  private async getDirectoryHandle(
    path: string,
    create = false,
  ): Promise<FileSystemDirectoryHandle> {
    const pathParts = path.split("/").filter((part) => part.length > 0);
    const root = this.directoryHandle;
    if (!root) {
      throw new Error("No directory selected. Use fs_select_directory first.");
    }

    let currentDir = root;
    for (const part of pathParts) {
      currentDir = await currentDir.getDirectoryHandle(part, { create });
    }

    return currentDir;
  }

  private async searchFiles(
    args: SearchFilesArgs,
  ): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return noDirectoryResult();
    }

    const results: string[] = [];
    const searchDir = args.path
      ? await this.getDirectoryHandle(args.path)
      : this.directoryHandle;

    await this.searchInDirectory(searchDir, "", {
      pattern: args.pattern,
      content: args.content,
      maxDepth: args.maxDepth,
      caseSensitive: args.caseSensitive,
      results,
    });

    return [
      {
        type: "text",
        text:
          results.length > 0
            ? `Found ${results.length} matches:\n${results.join("\n")}`
            : "No matches found",
      },
    ];
  }

  private async matchesContent(
    handle: FileSystemFileHandle,
    content: string,
    caseSensitive: boolean,
  ): Promise<boolean> {
    try {
      const file = await handle.getFile();
      const text = await file.text();
      const searchText = caseSensitive ? text : text.toLowerCase();
      const searchContent = caseSensitive ? content : content.toLowerCase();
      return searchText.includes(searchContent);
    } catch {
      // Skip files that can't be read
      return false;
    }
  }

  private async fileMatches(
    handle: FileSystemFileHandle,
    name: string,
    options: SearchTreeOptions,
  ): Promise<boolean> {
    let matches = false;
    if (options.pattern) {
      const regex = this.globToRegex(options.pattern, options.caseSensitive);
      matches = regex.test(name);
    }
    if (!matches && options.content) {
      matches = await this.matchesContent(
        handle,
        options.content,
        options.caseSensitive,
      );
    }
    return matches;
  }

  private async searchInDirectory(
    dirHandle: FileSystemDirectoryHandle,
    currentPath: string,
    options: SearchTreeOptions,
  ): Promise<void> {
    if (options.maxDepth <= 0) return;

    for await (const [name, handle] of dirHandle.entries()) {
      const fullPath = currentPath ? `${currentPath}/${name}` : name;
      if (handle.kind === "file") {
        const matches = await this.fileMatches(handle, name, options);
        if (matches || (!options.pattern && !options.content)) {
          options.results.push(fullPath);
        }
      } else {
        await this.searchInDirectory(handle, fullPath, {
          ...options,
          maxDepth: options.maxDepth - 1,
        });
      }
    }
  }

  private globToRegex(pattern: string, caseSensitive: boolean): RegExp {
    const escaped = pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".");

    const flags = caseSensitive ? "" : "i";
    return new RegExp(`^${escaped}$`, flags);
  }

  private async copyFile(
    source: string,
    destination: string,
  ): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return noDirectoryResult();
    }

    const sourceHandle = await this.getFileHandle(source);
    const file = await sourceHandle.getFile();
    const content = await file.arrayBuffer();

    const destHandle = await this.getFileHandle(destination, true);
    const writable = await destHandle.createWritable();
    await writable.write(content);
    await writable.close();

    return [
      {
        type: "text",
        text: `Successfully copied ${source} to ${destination}`,
      },
    ];
  }

  private async moveFile(
    source: string,
    destination: string,
  ): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return noDirectoryResult();
    }

    // Copy the file first
    await this.copyFile(source, destination);

    // Then delete the source
    await this.deleteFile(source);

    return [
      {
        type: "text",
        text: `Successfully moved ${source} to ${destination}`,
      },
    ];
  }

  private async tryGetFileInfo(
    path: string,
  ): Promise<RPCToolCallContent[] | null> {
    try {
      const fileHandle = await this.getFileHandle(path);
      const file = await fileHandle.getFile();

      const info = [
        `File: ${path}`,
        `Name: ${file.name}`,
        `Size: ${this.formatBytes(file.size)}`,
        `Type: ${file.type || "Unknown"}`,
        `Last Modified: ${new Date(file.lastModified).toLocaleString()}`,
      ];

      return [
        {
          type: "text",
          text: info.join("\n"),
        },
      ];
    } catch {
      return null;
    }
  }

  private async tryGetDirectoryInfo(
    path: string,
  ): Promise<RPCToolCallContent[] | null> {
    try {
      const dirHandle = await this.getDirectoryHandle(path);
      let fileCount = 0;
      let dirCount = 0;

      for await (const [, handle] of dirHandle.entries()) {
        if (handle.kind === "file") fileCount++;
        else dirCount++;
      }

      const info = [
        `Directory: ${path}`,
        `Files: ${fileCount}`,
        `Subdirectories: ${dirCount}`,
      ];

      return [
        {
          type: "text",
          text: info.join("\n"),
        },
      ];
    } catch {
      return null;
    }
  }

  private async getFileInfo(path: string): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return noDirectoryResult();
    }

    const fileInfo = await this.tryGetFileInfo(path);
    if (fileInfo) return fileInfo;
    const dirInfo = await this.tryGetDirectoryInfo(path);
    if (dirInfo) return dirInfo;
    return [
      {
        type: "text",
        text: `Path not found: ${path}`,
      },
    ];
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return "0 Bytes";
    const k = 1024;
    const sizes = ["Bytes", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
  }

  private appendDuplicateGroups(
    groups: Map<string, string[]>,
    label: (key: string, count: number) => string,
  ): string[] {
    const duplicates: string[] = [];
    for (const [key, paths] of groups) {
      if (paths.length > 1) {
        duplicates.push(label(key, paths.length));
        paths.forEach((p) => duplicates.push(`  ${p}`));
        duplicates.push("");
      }
    }
    return duplicates;
  }

  private async formatContentDuplicates(
    files: FileEntry[],
  ): Promise<string> {
    // Group by content hash
    const hashMap = new Map<string, string[]>();
    for (const file of files) {
      try {
        const fileHandle = await this.getFileHandle(file.path);
        const fileObj = await fileHandle.getFile();
        const arrayBuffer = await fileObj.arrayBuffer();
        const hash = await this.generateHash(arrayBuffer);
        const existing = hashMap.get(hash);
        if (existing) existing.push(file.path);
        else hashMap.set(hash, [file.path]);
      } catch {
        // Skip files that can't be read
        continue;
      }
    }

    const duplicates = this.appendDuplicateGroups(
      hashMap,
      (_key, count) => `Duplicate content (${count} files):`,
    );
    return duplicates.length > 0
      ? duplicates.join("\n")
      : "No duplicate files found by content";
  }

  private formatNameDuplicates(files: FileEntry[]): string {
    // Group by name
    const nameMap = new Map<string, string[]>();
    for (const file of files) {
      const existing = nameMap.get(file.name);
      if (existing) existing.push(file.path);
      else nameMap.set(file.name, [file.path]);
    }

    const duplicates = this.appendDuplicateGroups(
      nameMap,
      (name, count) => `Duplicate name "${name}" (${count} files):`,
    );
    return duplicates.length > 0
      ? duplicates.join("\n")
      : "No duplicate files found by name";
  }

  private async findDuplicates(
    path: string,
    byContent: boolean,
  ): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return noDirectoryResult();
    }

    const searchDir = path
      ? await this.getDirectoryHandle(path)
      : this.directoryHandle;
    const files: FileEntry[] = [];

    await this.collectFiles(searchDir, "", files);

    const text = byContent
      ? await this.formatContentDuplicates(files)
      : this.formatNameDuplicates(files);
    return [
      {
        type: "text",
        text,
      },
    ];
  }

  private async collectFiles(
    dirHandle: FileSystemDirectoryHandle,
    currentPath: string,
    files: FileEntry[],
  ): Promise<void> {
    for await (const [name, handle] of dirHandle.entries()) {
      const fullPath = currentPath ? `${currentPath}/${name}` : name;

      if (handle.kind === "file") files.push({ path: fullPath, name });
      else {
        await this.collectFiles(handle, fullPath, files);
      }
    }
  }

  private async generateHash(buffer: ArrayBuffer): Promise<string> {
    const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  private async getTreeView(
    path: string,
    maxDepth: number,
    showHidden: boolean,
  ): Promise<RPCToolCallContent[]> {
    if (!this.directoryHandle) {
      return noDirectoryResult();
    }

    const searchDir = path
      ? await this.getDirectoryHandle(path)
      : this.directoryHandle;
    const tree: string[] = [];

    await this.buildTree(searchDir, "", { maxDepth, showHidden, tree });

    return [
      {
        type: "text",
        text: tree.length > 0 ? tree.join("\n") : "Empty directory",
      },
    ];
  }

  private async readSortedEntries(
    dirHandle: FileSystemDirectoryHandle,
    showHidden: boolean,
  ): Promise<[string, FileSystemDirectoryHandle | FileSystemFileHandle][]> {
    const entries: [string, FileSystemDirectoryHandle | FileSystemFileHandle][] =
      [];
    for await (const entry of dirHandle.entries()) entries.push(entry);

    // Filter hidden files if needed
    const filteredEntries = showHidden
      ? entries
      : entries.filter(([name]) => !name.startsWith("."));

    // Sort: directories first, then files
    filteredEntries.sort(([nameA, handleA], [nameB, handleB]) => {
      if (handleA.kind !== handleB.kind) {
        return handleA.kind === "directory" ? -1 : 1;
      }
      return nameA.localeCompare(nameB);
    });
    return filteredEntries;
  }

  private async buildTree(
    dirHandle: FileSystemDirectoryHandle,
    prefix: string,
    options: TreeBuildOptions,
  ): Promise<void> {
    if (options.maxDepth <= 0) return;

    const entries = await this.readSortedEntries(
      dirHandle,
      options.showHidden,
    );
    for (let i = 0; i < entries.length; i++) {
      const [name, handle] = entries[i];
      const isLast = i === entries.length - 1;
      const connector = isLast ? "└── " : "├── ";
      const icon = handle.kind === "directory" ? "📁 " : "📄 ";

      options.tree.push(`${prefix}${connector}${icon}${name}`);

      if (handle.kind === "directory") {
        const newPrefix = prefix + (isLast ? "    " : "│   ");
        await this.buildTree(handle, newPrefix, {
          ...options,
          maxDepth: options.maxDepth - 1,
        });
      }
    }
  }
}
