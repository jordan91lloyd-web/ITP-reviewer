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
import { costStoreTools } from "./tools/cost-store";
import { costStoreAnalysisTools } from "./tools/cost-store-analysis";
import { programTools } from "./tools/program";
import { photoTools } from "./tools/photos";

/** Tool modules grouped by area. The groups are shown on the dashboard's Claude Tools tab. */
export const TOOL_GROUPS: { group: string; tools: ToolDef[] }[] = [
  { group: "System", tools: systemTools },
  { group: "Any Procore endpoint", tools: procoreApiTools },
  { group: "Projects", tools: projectTools },
  { group: "Templates & locations", tools: [...templateTools, ...templateCompareTools] },
  { group: "Inspections", tools: inspectionTools },
  { group: "Documents & correspondence", tools: documentTools },
  { group: "People & directory", tools: peopleTools },
  { group: "Outstanding work", tools: workTools },
  { group: "Site photos", tools: photoTools },
  { group: "ITP reviews", tools: reviewTools },
  { group: "Cost & program", tools: [...financialTools, ...costAnalysisTools, ...programTools, ...costStoreTools, ...costStoreAnalysisTools] },
];

export const ALL_TOOLS: ToolDef[] = TOOL_GROUPS.flatMap((g) => g.tools);

export function registerAllTools(server: McpServerArg, ctx: ToolContext) {
  registerTools(server, ctx, ALL_TOOLS);
}
