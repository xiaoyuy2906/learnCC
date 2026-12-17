import Anthropic from "@anthropic-ai/sdk"

export type AssistantMessage = {
  content: Anthropic.Messages.ContentBlock[]
  role: "assistant"
}

export type UserMessage = {
  content: string | Anthropic.ContentBlockParam[]
  role: "user"
}

export type Message = AssistantMessage | UserMessage

export type AgentTool = {
  name: Anthropic.Tool['name']
  definition: Anthropic.Tool
  execute: (input: Record<string, unknown>) => Promise<string> | string
}