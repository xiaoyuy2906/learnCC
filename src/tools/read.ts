import Anthropic from "@anthropic-ai/sdk"
import * as z from "zod"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { workDir } from "../config.js"
import type { AgentTool } from "../types.js"

const ReadInputSchema = z.object({
  path: z.string(),
  limit: z.int().exactOptional(),
  offset: z.int().exactOptional()
})


const readFileTool = {
  name: "readFile" as const,
  description: "Read file contents.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "The path of the file to be read."
      },
      offset: {
        type: "integer",
        description: "Line number to start reading from (1-indexed)"
      },
      limit: {
        type: "integer",
        description: "Maximum number of lines to read"
      }
    },
    required: ["path"] as const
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

async function runRead(input: Record<string, unknown>) {
  const DEFAULT_MAX_LINES = 2000
  try {
    let { path: inputPath, offset, limit } = ReadInputSchema.parse(input)

    // Read text content. Convert offset from 1-indexed input to 0-indexed line access.
    const startLine = offset ? Math.max(0, offset - 1) : 0;

    const filePath = checkPath(inputPath)
    const contents = await readFile(filePath, { encoding: "utf8" })
    const totalLines = contents.split("\n")

    if (startLine >= totalLines.length) {
      throw new Error(`Offset ${offset} is beyond end of file (${totalLines.length} lines total)`);
    }

    let outputLines

    limit = limit ?? DEFAULT_MAX_LINES

    if (startLine + limit < totalLines.length) {
      outputLines = totalLines.slice(startLine, startLine + limit).concat(`... (${totalLines.length - limit - startLine} more lines, use offset = ${startLine + limit + 1} to continue)`)
    } else {
      outputLines = totalLines.slice(startLine)
    }


    return outputLines.join("\n") || "(empty file)"
  } catch (err) {
    if (err instanceof z.ZodError) {
      throw new Error(z.prettifyError(err))
    }
    throw err
  }
}


export function createReadToolDefinition(cwd: string): AgentTool {

  return {
    name: readFileTool.name,
    definition: readFileTool,
    execute: runRead
  }
}
