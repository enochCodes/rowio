import { McpServer, createMcpHandler, fromJsonSchema, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { AppError, toAppError } from "../errors.js";
import type { Principal } from "../principal.js";
import type { Runtime } from "./runtime.js";

/**
 * Publish the schema to the agent but leave checking to the runtime, so that
 * REST and MCP give the same errors and bad calls reach the audit log too.
 */
const publishOnly = (schema: z.ZodObject) =>
  fromJsonSchema(z.toJSONSchema(schema, { io: "input" }) as Parameters<typeof fromJsonSchema>[0], {
    getValidator: () => (input) => ({ valid: true, data: input as never, errorMessage: undefined }),
  });

const reply = (value: unknown, isError = false): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  isError,
});

async function attempt(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return reply(await fn());
  } catch (err) {
    return reply(toAppError(err), true);
  }
}

export function mcpEndpoint(runtime: Runtime, name: string) {
  async function serverFor(principal: Principal) {
    const server = new McpServer({ name, version: "0.1.0" });
    for (const [actionName, action] of runtime.actions) {
      // An agent only sees the tools it can use.
      if (!(await runtime.mayCall(principal, actionName))) continue;
      const needsApproval = action.agent?.approval === "human";
      server.registerTool(
        actionName.replace(".", "_"),
        {
          description: action.description + (needsApproval ? " The user must approve each call before it runs." : ""),
          inputSchema: publishOnly(action.input),
          annotations: { readOnlyHint: action.agent?.readOnly ?? false },
        },
        (input) => attempt(() => runtime.execute(principal, actionName, input ?? {}, "mcp")),
      );
    }
    server.registerTool(
      "approvals_status",
      {
        description: "Check whether the user has approved an action you requested, and get its result.",
        inputSchema: z.object({ approvalId: z.string() }),
        annotations: { readOnlyHint: true },
      },
      ({ approvalId }) =>
        attempt(async () => {
          const [approval] = await runtime.data.approvals.list(principal, approvalId);
          if (!approval) throw new AppError("not_found", "There is no approval with that id.");
          return approval;
        }),
    );
    return server;
  }

  return (request: Request, principal: Principal) =>
    createMcpHandler(() => serverFor(principal), { onerror: (e) => console.error(e) }).fetch(request);
}
