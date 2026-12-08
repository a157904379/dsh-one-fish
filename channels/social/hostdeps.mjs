// Internal DSH SDK seam. No profile discovery and no original plugin lookup.
import z from '@deepseek-ai/schemastery';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
export function candidateRoots() { return []; }
export function wrapHostDefineTool(defineTool) { return typeof defineTool === 'function' ? defineTool : options => options; }
export async function loadHostDeps() { return { z, defineTool: options => options, createUserMessage, notes: ['Declared DSH SDK imports; all social modules are package-relative.'] }; }
