import Anthropic from "@anthropic-ai/sdk"
import * as readline from "node:readline/promises"
import "dotenv/config"
import { masterTools } from "./toolset.js"
import { styleText } from "node:util"
import { model, max_tokens, buildSystemPrompt, client, maxReactiveRetries } from "./config.js"
import { prepare, reactiveCompact, compactHistory } from "./compact.js"
import { buildMemoryPrompt, loadMemories, extractMemories, consolidateMemories } from "./memory.js"
import type { MessageStream } from "@anthropic-ai/sdk/lib/MessageStream.mjs"
import { AgentEventEmitter, createAgentEmitter } from "./agentEvents.js"
import { triggerHooks } from "./hooks.js"
import { executeToolCalls, masterToolHandlerMap } from "./toolHandlers.js"

async function agentLoop(
  messages: Anthropic.MessageParam[],
  activeRequest: string,
  emitter: AgentEventEmitter,
  rl: readline.Interface
) {
  const relevantMemories = await loadMemories(messages)
  const system = buildSystemPrompt() + "\n\n" + (await buildMemoryPrompt(relevantMemories))

  emitter.emit("agent_start")

  let roundSinceLastTodo: number = 0
  let reactiveRetries = 0

  // Each round: call Claude, run its tools, send the results back.
  while (true) {
    // Await first so messages.length is read after prepare finishes
    const prepared = await prepare(messages, activeRequest)
    messages.splice(0, messages.length, ...prepared)

    emitter.emit("turn_start")

    let stream: MessageStream<null>

    let response

    try {
      stream = client.messages.stream({
        model,
        max_tokens,
        tools: masterTools,
        messages,
        system
      })

      emitter.emit("message_start")

      for await (const event of stream) {
        emitter.emit("message_update", { assistantMessageEvent: event })
      }

      response = await stream.finalMessage()
      emitter.emit("message_end", { message: { role: "assistant", content: response.content } })

      reactiveRetries = 0
    } catch (err) {
      const errMsg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase()
      const keywords = ["prompt_too_long", "prompt is too long", "too many tokens"]
      if (keywords.some(word => errMsg.includes(word)) && reactiveRetries < maxReactiveRetries) {
        console.log("[reactive compact]")
        const compacted = await reactiveCompact(messages, activeRequest)
        messages.splice(0, messages.length, ...compacted)
        reactiveRetries++
        continue
      }
      throw err
    }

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

      if (await extractMemories(messages)) {
        await consolidateMemories()
      }

      emitter.emit("turn_end", { message: assistantMessage, toolResults: [] })
      emitter.emit("agent_end", { messages })

      return
    }

    // Run every tool call in this response. A denied call still gets a tool_result.
    const toolResults: Anthropic.ToolResultBlockParam[] = []
    let usedTodo: boolean = false
    let compactRequested: boolean = false

    await executeToolCalls(toolResults, assistantMessage, masterToolHandlerMap, emitter, rl)

    for (const block of response.content) {
      if (block.type === "tool_use") {
        if (block.name == "todoWrite") {
          usedTodo = true
        }

        if (block.name == "compact") {
          compactRequested = true
        }
      }
    }

    // Send all results in one user message. After 3 rounds without todoWrite, add a reminder.
    usedTodo ? (roundSinceLastTodo = 0) : roundSinceLastTodo++
    if (roundSinceLastTodo >= 3) {
      const todoReminder: Anthropic.TextBlockParam = {
        type: "text",
        text: "<reminder>Update your todos.</reminder>"
      }
      roundSinceLastTodo = 0
      messages.push({ role: "user", content: [...toolResults, todoReminder] })
    } else {
      messages.push({ role: "user", content: toolResults })
    }

    emitter.emit("turn_end", { message: assistantMessage, toolResults })

    if (compactRequested) {
      const compact = await compactHistory(messages, activeRequest)
      messages.splice(0, messages.length, ...compact)
    }
  }
}

async function main() {
  const msgHistory: Anthropic.MessageParam[] = []
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const emitter = createAgentEmitter("master")

  emitter.emit("session_start")

  while (true) {
    const input = await rl.question(`s09 (${new Date().toISOString()}) >> `)
    if (["q", "exit", ""].includes(input.trim().toLowerCase())) {
      break
    }
    await triggerHooks("UserPromptSubmit", input)
    msgHistory.push({ role: "user", content: input })
    try {
      await agentLoop(msgHistory, input, emitter, rl)
    } catch (err) {
      // API failed (network, rate limit, bad key...): report it and keep the session alive
      console.log(styleText("red", `\nAPI error: ${err instanceof Error ? err.message : String(err)}`))
    }
  }

  rl.close()
}

main()
