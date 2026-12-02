/**
 * Ask's own tools (specs/004-ask-tools): the messages of a conversation in which the model can call tools, and one
 * turn of it. Yogurt defines and runs every tool itself, whichever server the model is on.
 */

/** a call the model made: arguments as the JSON text it wrote (it may not be valid) */
export type ToolCall = { id: string; name: string; arguments: string }

export type ToolMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string }

/** what the model is told about a tool: parameters as JSON Schema */
export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> }

/** final: the last turn, which must answer (no tools offered) */
export type TurnRequest = { messages: ToolMessage[]; tools: ToolSpec[]; final?: boolean; maxTokens?: number }
export type TurnResult = { text: string; calls: ToolCall[] }
