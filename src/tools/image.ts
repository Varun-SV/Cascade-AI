// ─────────────────────────────────────────────
//  Cascade AI — Image Analysis Tool
// ─────────────────────────────────────────────

import fs from 'node:fs/promises';
import path from 'node:path';
import type { ImageAttachment, ToolExecuteOptions } from '../types.js';
import { BaseTool } from './base.js';
import { WithheldError } from './file.js';
import { resolveInWorkspace } from './utils/workspace-path.js';

export class ImageAnalyzeTool extends BaseTool {
  readonly name = 'image_analyze';
  readonly description = 'Analyze an image file and describe its contents. Only available when using a vision-capable model.';
  readonly inputSchema = {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path to the image file' },
      prompt: { type: 'string', description: 'What to look for or ask about the image' },
    },
    required: ['path'],
  };

  async execute(input: Record<string, unknown>, options: ToolExecuteOptions): Promise<string> {
    const filePath = input['path'] as string;
    const prompt = (input['prompt'] as string | undefined) ?? 'Describe this image in detail.';
    // In the workspace, like every file tool: a bare relative path used to
    // resolve against the process's directory, so the file checked against
    // the protected paths and the file read could be two different files.
    const absPath = resolveInWorkspace(this.workspaceRoot, filePath);
    if (!this.readGate(options)(absPath)) throw new WithheldError(filePath);
    if (!options.showImage) {
      return 'Error: the model working on this subtask cannot see images. Say that this part needs a model that can see images; do not guess what the image shows.';
    }

    // Shown to the model with its next request. It used to come back as the
    // tool's result: the whole file as base64 text, which no model can see as
    // a picture and which filled the context.
    const attachment = await fileToImageAttachment(absPath);
    options.showImage(attachment, `image_analyze: ${filePath}. ${prompt}`);
    return `Showing ${filePath}; it comes with your next message. ${prompt} To look closer at a part of it, use view_image with a region.`;
  }
}

export async function fileToImageAttachment(filePath: string): Promise<ImageAttachment> {
  const data = await fs.readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mimeMap: Record<string, ImageAttachment['mimeType']> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
  };
  const mimeType = mimeMap[ext] ?? 'image/jpeg';

  return {
    type: 'base64',
    data: data.toString('base64'),
    mimeType,
  };
}
