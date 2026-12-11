import Anthropic from "@anthropic-ai/sdk"
import { EventEmitter } from "node:events"
import figlet from "figlet"
import { styleText } from "node:util"

export type AgentEvent =
  // Agent lifecycle
  | { type: "agent_start" }
  | { type: "agent_end"; messages: Anthropic.Messages.MessageParam[] }
  // Turn lifecycle - a turn is one assistant response + any tool calls/results
  | { type: "turn_start" }
  | { type: "turn_end"; message: Anthropic.Messages.MessageParam; toolResults: Anthropic.ToolResultBlockParam[] }
  // Message lifecycle - emitted for system, user, assistant, and toolResult messages
  | { type: "message_start" }
  // Only emitted for assistant messages during streaming
  | { type: "message_update"; assistantMessageEvent: Anthropic.Messages.RawMessageStreamEvent }
  | { type: "message_end"; message: Anthropic.Messages.MessageParam }
  // Tool execution lifecycle
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: any }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; args: any; partialResult: any }
  | {
      type: "tool_execution_end"
      toolCallId: string
      toolName: string
      result: any
      isError: boolean
      /** Milliseconds `execute()` took, measured with a monotonic clock; absent when the tool did not run. */
      durationMs?: number
    }

type Config<T extends { type: string }> = {
  [E in T as E["type"]]: Exclude<keyof E, "type"> extends never ? [] : [Omit<E, "type">]
}

export class AgentEventEmitter extends EventEmitter<Config<AgentEvent>> {}

export function createAgentEmitter(type: "master" | "sub") {
  const emitter = new AgentEventEmitter()

  if (type == "master") {
    emitter.on("tool_execution_start", ({ toolName }) => {
      console.log(styleText("cyan", `> ${toolName}`))
    })

    emitter.on("session_start", () => {
      console.log(
        styleText(
          "cyan",
          figlet.textSync("Welcome To Learn CC!", {
            horizontalLayout: "default",
            verticalLayout: "default",
            width: 120,
            whitespaceBreak: true
          })
        )
      )
      console.log("s09: Memory - selective knowledge across sessions")
      console.log("Enter a question, press Enter to send. Type q to quit.\n")
    })

    emitter.on("tool_execution_end", ({ result, toolName, isError }) => {
      if (toolName == "todoWrite") {
        return
      }

      const preview = result.length > 200 ? result.slice(0, 200) + "…" : result
      if (isError == false) {
        console.log(styleText("gray", `${toolName}: ${preview}`))
      } else {
        console.log(styleText("red", `✗ ${toolName}: ${preview}`))
      }
    })
  }

  if (type == "sub") {
    emitter.on("tool_execution_start", ({ toolName }) => {
      console.log(styleText("cyan", `> [sub] ${toolName}`))
    })

    emitter.on("agent_start", () => {
      console.log(styleText("magenta", "\n[Subagent spawned]"))
    })

    emitter.on("agent_end", ({ messages }) => {
      if (messages.length > 60) {
        console.log(styleText("magenta", "[Subagent stopped]"))
      } else {
        console.log(styleText("magenta", "[Subagent done]"))
      }
    })

    emitter.on("tool_execution_end", ({ result, toolName, isError }) => {
      if (toolName == "todoWrite") {
        return
      }

      const preview = result.length > 100 ? result.slice(0, 100) + "…" : result
      if (isError == false) {
        console.log(styleText("gray", `  [sub] ${toolName}: ${preview}`))
      } else {
        console.log(styleText("red", `  [sub] ✗ ${toolName}: ${preview}`))
      }
    })
  }

  emitter.on("agent_end", () => {})
  emitter.on("turn_start", () => {})
  emitter.on("turn_end", () => {})
  emitter.on("message_start", () => {
    process.stdout.write(styleText(["bold", "green"], `Claude (${new Date().toISOString()}) >> `))
  })
  emitter.on("message_update", ({ assistantMessageEvent }) => {
    if (assistantMessageEvent.type === "content_block_delta" && assistantMessageEvent.delta.type === "text_delta") {
      process.stdout.write(assistantMessageEvent.delta.text)
    }
  })
  emitter.on("message_end", () => {
    process.stdout.write("\n")
  })

  emitter.on("tool_execution_update", () => {})
  emitter.on("tool_execution_end", () => {})

  return emitter
}
