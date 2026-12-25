import { stepCountIs, ToolLoopAgent, type LanguageModel, type ToolSet } from "ai";

import { buildAgentInstructions } from "./instructions";
import { canTextCustomers, createReceptionistTools, type AgentToolContext } from "./tools";

export type ReceptionistAgent = ToolLoopAgent<never, ToolSet>;

export function createReceptionistAgent(input: { model: LanguageModel; context: AgentToolContext; extraInstructions?: string }): ReceptionistAgent {
  // Voice callers are waiting. Asynchronous email can afford additional
  // knowledge lookups, without changing the voice latency budget.
  const toolSteps = input.context.channel === "email" ? 8 : 4;
  return new ToolLoopAgent({
    model: input.model,
    instructions: [buildAgentInstructions(input.context.snapshot, input.context.channel, { intakeOnly: input.context.intakeOnly ?? false, hasTrustedCallerId: Boolean(input.context.callerPhone), canText: canTextCustomers(input.context) }), input.extraInstructions].filter(Boolean).join("\n\n"),
    tools: createReceptionistTools(input.context),
    stopWhen: stepCountIs(toolSteps + 1),
    // A run that used every step on tools would end with nothing to say, so
    // the extra step can only answer.
    prepareStep: ({ stepNumber }) => (stepNumber >= toolSteps ? { toolChoice: "none" as const } : {}),
  });
}
