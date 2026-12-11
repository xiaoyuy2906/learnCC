import path from "node:path"
import Anthropic from "@anthropic-ai/sdk"
import { styleText } from "node:util"
import { readFile, mkdir, writeFile, glob } from "node:fs/promises"
import * as readline from "node:readline/promises"
import { execSync } from "child_process"
import { workDir, loadSkills, client, model, max_tokens, subSystem } from "./config.js"
import { type TodoList, subTools, type SubToolName, type BaseToolName, type MasterToolName } from "./toolset.js"
import { triggerHooks } from "./hooks.js"
import { AgentEventEmitter, createAgentEmitter } from "./agentEvents.js"
import { type AssistantMessage } from "./types.js"

// s02: Tool Definitions & Dispatch

type ToolHandler = (input: Record<string, unknown>, rl: readline.Interface) => string | Promise<string>

function checkPath(p: string): string {
  const resolvedPath = path.resolve(workDir, p)
  if (resolvedPath.startsWith(workDir + path.sep)) {
    return p
  } else {
    throw new Error(`Path escapes workspace: ${p}`)
  }
}

function extractText(contentBlockArr: Anthropic.Messages.ContentBlockParam[]) {
  return contentBlockArr
    .filter(block => block.type == "text")
    .map(textBlock => textBlock.text)
    .join("\n")
}

function isToolName<T extends Record<SubToolName, ToolHandler>>(name: string, handlers: T): name is keyof T & string {
  return Object.hasOwn(handlers, name)
}

async function runTool(
  name: string,
  input: Record<string, unknown>,
  handlers: Record<SubToolName, ToolHandler>,
  rl: readline.Interface
): Promise<string> {
  if (isToolName(name, handlers)) {
    return await handlers[name](input, rl) // 这里 name 是 ToolName 了
  }
  return `Error: Unknown tool: ${name}`
}

async function executeTool(
  block: Anthropic.Messages.ToolUseBlock,
  handlers: typeof subToolHandlerMap,
  emitter: AgentEventEmitter,
  rl: readline.Interface
) {
  emitter.emit("tool_execution_start", {
    toolCallId: block.id,
    args: block.input,
    toolName: block.name
  })

  const denyMessage = await triggerHooks("PreToolUse", block, rl)

  if (!denyMessage) {
    const result = await runTool(block.name, block.input as Record<string, unknown>, handlers, rl)
    await triggerHooks("PostToolUse", block, result)
    return result
  } else {
    throw denyMessage
  }
}

export async function executeToolCalls(
  toolResults: Anthropic.ToolResultBlockParam[],
  assistantMessage: AssistantMessage,
  handlers: typeof subToolHandlerMap,
  emitter: AgentEventEmitter,
  rl: readline.Interface
) {
  for (const block of assistantMessage.content) {
    if (block.type === "tool_use") {
      try {
        const result = await executeTool(block, handlers, emitter, rl)
        emitter.emit("tool_execution_end", {
          toolCallId: block.id,
          result,
          toolName: block.name,
          isError: false
        })

        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: result
        })
      } catch (err) {
        emitter.emit("tool_execution_end", {
          toolCallId: block.id,
          result: String(err),
          toolName: block.name,
          isError: true
        })

        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: String(err),
          is_error: true
        })
      }
    }
  }
}

function runBash(input: Record<string, unknown>) {
  const command = input.command as string
  // const dangerous = ["rm -rf /", "sudo", "shutdown", "reboot", "> /dev/"]
  // if (dangerous.some(it => (command as string).includes(it))) {
  //   // ["rm -rf /", "sudo", "shutdown", "reboot", "> /dev/"].some(it=>('sudo rm -rf /').includes(it))
  //   return "Error: Dangerous command blocked"
  // }
  try {
    const result = execSync(command, {
      cwd: process.cwd(),
      timeout: 120000,
      encoding: "utf-8"
    })
    return result.slice(0, 50000) || "(no output)"
  } catch (e: any) {
    if (e.code === "ETIMEDOUT") {
      return "Error: Timeout (120s)"
    }
    // Many tools (tsc, test runners) print the failure reason to stdout, so return both streams
    const output = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim()
    return `Error: ${output || e.message}`.slice(0, 50000)
  }
}

async function runRead(input: Record<string, unknown>) {
  const limit = input.limit as number | undefined | null
  try {
    const filePath = checkPath(input.path as string)
    const contents = await readFile(filePath, { encoding: "utf8" })
    let lines = contents.split("\n")
    if (limit && limit < lines.length) {
      lines = lines.slice(0, limit).concat(`... (${lines.length - limit} more lines)`)
    }
    return lines.join("\n") || "(empty file)"
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`
  }
}

async function runWrite(input: Record<string, unknown>) {
  const content = input.content as string
  try {
    const filePath = checkPath(input.path as string)
    await mkdir(path.dirname(filePath), { recursive: true })
    await writeFile(filePath, content)
    return `Wrote ${content.length} bytes to ${filePath}`
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`
  }
}

async function runEdit(input: Record<string, unknown>) {
  const oldText = input.oldText as string
  const newText = input.newText as string
  try {
    const filePath = checkPath(input.path as string)
    const contents = await readFile(filePath, { encoding: "utf8" })
    if (contents.includes(oldText)) {
      await writeFile(
        filePath,
        contents.replace(oldText, () => newText)
      )
      return `Edited ${filePath}`
    } else {
      return `Error: Text not found in ${filePath}`
    }
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`
  }
}

async function runGlob(input: Record<string, unknown>) {
  const pattern = input.pattern as string
  const result = []
  try {
    for await (const entry of glob(pattern, { cwd: workDir })) {
      result.push(checkPath(entry))
    }
    return result.join("\n") || "(no matches)"
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`
  }
}

function runCompact() {
  return "Compaction requested after this tool batch."
}

function validateTodoList(todos: TodoList | string) {
  if (typeof todos == "string") {
    try {
      todos = JSON.parse(todos)
    } catch (e) {
      throw new Error("todos must be an array or a JSON array string")
    }
  }

  if (!Array.isArray(todos)) {
    throw new Error("todos must be an array")
  }

  if (todos.length > 20) {
    throw new Error("Max 20 todos allowed")
  }

  const validated: TodoList = []
  let count = 0

  for (const [index, todo] of Object.entries(todos)) {
    if (typeof todo == "object" && todo != null && !Array.isArray(todo)) {
      const content = String(todo.content ?? "").trim()
      const status = String(todo.status ?? "pending").toLowerCase()
      if (!content) {
        throw new Error(`todos[${index}] requires content`)
      }
      if (!["pending", "in_progress", "completed"].includes(status)) {
        throw new Error(`todos[${index}] has invalid status ${status}`)
      }
      if (status == "in_progress") {
        count++
      }
      validated.push({
        content,
        status: status as TodoList[number]["status"]
      })
    } else {
      throw new Error(`todos[${index}] must be an object`)
    }
  }

  if (count > 1) {
    throw new Error("Only one todo can be in_progress at a time")
  }

  return validated
}

// Each call creates its own todoList (closure), so agents don't share one.
function createTodoWrite() {
  let todoList: TodoList = []

  return function runTodoWrite(input: Record<string, unknown>) {
    const markerMap = {
      pending: "[ ]",
      in_progress: "[>]",
      completed: "[x]"
    } as const

    const colorMap = {
      pending: "gray",
      in_progress: "cyan",
      completed: "green"
    } as const

    function renderTodos() {
      if (todoList.length === 0) {
        return "No todos."
      }
      const doneCount = todoList.filter(todo => todo.status == "completed").length
      const lines = todoList.map(todo => `${markerMap[todo.status]} ${todo.content}`)
      lines.push(`\n(${doneCount}/${todoList.length} completed)`)
      return lines.join("\n")
    }

    function printTodos() {
      console.log(styleText(["bold", "yellow"], "\n## Current Tasks"))
      for (const todo of todoList) {
        console.log(styleText(colorMap[todo.status], `${markerMap[todo.status]} ${todo.content}`))
      }
    }

    try {
      todoList = validateTodoList(input.todos as TodoList | string)
      printTodos()
      return renderTodos()
    } catch (e) {
      const errMsg = `Error: ${e instanceof Error ? e.message : String(e)}`
      console.log(styleText("red", errMsg))
      return errMsg
    }
  }
}

async function spawnSubagent(input: Record<string, unknown>, rl: readline.Interface) {
  const emitter = createAgentEmitter("sub")
  emitter.emit("agent_start")
  const prompt = input.prompt as string
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: prompt }]
  // fresh todo list per subagent
  const thisHandler = {
    ...subToolHandlerMap,
    todoWrite: createTodoWrite()
  } satisfies Record<SubToolName, ToolHandler>

  for (let i = 0; i < 30; i++) {
    const response = await client.messages.create({
      model,
      max_tokens,
      tools: subTools,
      messages,
      system: subSystem
    })

    const assistantMessage = { role: "assistant", content: response.content } satisfies Anthropic.Messages.MessageParam

    messages.push(assistantMessage)

    // Any stop_reason other than "tool_use" ends this turn.
    if (response.stop_reason != "tool_use") {
      // A Stop hook can return a string to force another round.
      const force = await triggerHooks("Stop", messages)
      if (force) {
        messages.push({ role: "user", content: force })
        continue
      }
      emitter.emit("agent_end", { messages })
      return extractText(response.content) || "(no summary)"
    }

    const toolResults: Anthropic.ToolResultBlockParam[] = []
    await executeToolCalls(toolResults, assistantMessage, thisHandler, emitter, rl)
    messages.push({ role: "user", content: toolResults })
  }

  emitter.emit("agent_end", { messages })
  return "Subagent stopped after 30 turns without a final answer."
}

export const masterToolHandlerMap = {
  bash: runBash,
  readFile: runRead,
  writeFile: runWrite,
  editFile: runEdit,
  glob: runGlob,
  todoWrite: createTodoWrite(), // parent's own todo list
  task: spawnSubagent,
  loadSkill: loadSkills,
  compact: runCompact
} satisfies Record<MasterToolName, ToolHandler>

const subToolHandlerMap = {
  bash: runBash,
  readFile: runRead,
  writeFile: runWrite,
  editFile: runEdit,
  glob: runGlob,
  todoWrite: createTodoWrite() // placeholder for satisfies; spawnSubagent replaces it
} satisfies Record<SubToolName, ToolHandler>

export { runBash, runEdit, runGlob, runRead, runWrite, createTodoWrite }

export { type ToolHandler }
