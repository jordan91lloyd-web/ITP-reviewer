// ─── MCP tool registry ───────────────────────────────────────────────────────
// The single list of tool modules. To add a domain: create tools/<domain>.ts
// exporting an array of ToolDefs, then add it here. See docs/MCP-ARCHITECTURE.md.

import type { ToolContext } from "./core/context";
import { registerTools, type McpServerArg, type ToolDef } from "./core/define-tool";
import { systemTools } from "./tools/system";
import { procoreApiTools } from "./tools/procore-api";
import { projectTools } from "./tools/projects";
import { templateTools } from "./tools/templates";
import { inspectionTools } from "./tools/inspections";
import { documentTools } from "./tools/documents";
import { peopleTools } from "./tools/people";
import { workTools } from "./tools/work";
import { reviewTools } from "./tools/reviews";
import { templateCompareTools } from "./tools/template-compare";
import { financialTools } from "./tools/financials";
import { costAnalysisTools } from "./tools/cost-analysis";
import { programTools } from "./tools/program";
import { photoTools } from "./tools/photos";

export const ALL_TOOLS: ToolDef[] = [
  ...systemTools,
  ...procoreApiTools,
  ...projectTools,
  ...templateTools,
  ...templateCompareTools,
  ...inspectionTools,
  ...documentTools,
  ...peopleTools,
  ...workTools,
  ...reviewTools,
  ...financialTools,
  ...costAnalysisTools,
  ...programTools,
  ...photoTools,
];

export function registerAllTools(server: McpServerArg, ctx: ToolContext) {
  registerTools(server, ctx, ALL_TOOLS);
}
