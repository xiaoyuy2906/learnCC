
import Anthropic from "@anthropic-ai/sdk"
import * as z from "zod"
import { writeFile, mkdir } from "node:fs/promises"
import path from "node:path"
import { workDir } from "../config.js"
import type { AgentTool } from "../types.js"

const WriteInputSchema = z.object({
  path: z.string(),
  content: z.string(),
})


const writeFileTool = {
  name: "writeFile" as const,
  description: "Write content to file.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "The path of the file to be written."
      },
      content: {
        type: "string",
        description: "The content of the file to be written."
      }
    },
    required: ["path", "content"] as const
  }
} satisfies Anthropic.Tool

function checkPath(p: string): string {
  const resolvedPath = path.resolve(workDir, p)
  if (resolvedPath.startsWith(workDir + path.sep)) {
    return p
  } else {
    throw new Error(`Path escapes workspace: ${p}`)
  }
}

async function runWrite(input: Record<string, unknown>) {
  try {
    const { path: inputPath, content } = WriteInputSchema.parse(input)
    const filePath = checkPath(inputPath)
    await mkdir(path.dirname(filePath), { recursive: true })
    await writeFile(filePath, content)
    return `Wrote ${content.length} bytes to ${filePath}`
  } catch (err) {
    if (err instanceof z.ZodError) {
      throw new Error(z.prettifyError(err))
    }
    throw err
  }
}

export function createWriteToolDefinition(cwd: string): AgentTool {
  return {
    name: writeFileTool.name,
    definition: writeFileTool,
    execute: runWrite
  }
}