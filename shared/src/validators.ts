import { z } from "zod";
import { AGENT_STATUSES, PROVIDERS, TASK_STATUSES } from "./types.js";

const trimmed = (max: number) => z.string().trim().max(max);

export const createCompanySchema = z.object({
  name: trimmed(120).min(1),
  prefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9]{1,7}$/, "prefix must be 2-8 letters or digits, starting with a letter")
    .optional(),
  mission: trimmed(4000).default(""),
});
export type CreateCompanyInput = z.infer<typeof createCompanySchema>;

/** A monthly budget in USD; null removes the cap. */
export const budgetSchema = z.number().finite().min(0).max(1_000_000).nullable();

export const updateCompanySchema = createCompanySchema
  .pick({ name: true, mission: true })
  .extend({ budgetMonthlyUsd: budgetSchema })
  .partial();

export const createAgentSchema = z.object({
  name: trimmed(80).min(1),
  title: trimmed(120).min(1),
  reportsTo: z.string().min(1).nullable().default(null),
  instructions: trimmed(8000).default(""),
  model: trimmed(80).default(""),
  provider: z.enum(PROVIDERS).optional(),
  budgetMonthlyUsd: budgetSchema.default(null),
});
export type CreateAgentInput = z.infer<typeof createAgentSchema>;

export const updateAgentSchema = z
  .object({
    name: trimmed(80).min(1),
    title: trimmed(120).min(1),
    reportsTo: z.string().min(1).nullable(),
    instructions: trimmed(8000),
    model: trimmed(80),
    provider: z.enum(PROVIDERS),
    status: z.enum(AGENT_STATUSES),
    budgetMonthlyUsd: budgetSchema,
  })
  .partial();

export const createTaskSchema = z.object({
  title: trimmed(200).min(1),
  description: trimmed(20000).default(""),
  assigneeAgentId: z.string().min(1).nullable().default(null),
  parentId: z.string().min(1).nullable().default(null),
  status: z.enum(TASK_STATUSES).default("todo"),
});
export type CreateTaskInput = z.infer<typeof createTaskSchema>;

export const updateTaskSchema = z
  .object({
    title: trimmed(200).min(1),
    description: trimmed(20000),
    assigneeAgentId: z.string().min(1).nullable(),
    status: z.enum(TASK_STATUSES),
  })
  .partial();
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

export const createCommentSchema = z.object({
  body: trimmed(50000).min(1),
});

const tagList = z
  .array(z.string().trim().toLowerCase().min(1).max(40))
  .max(12)
  .transform((tags) => [...new Set(tags)]);

export const createMemorySchema = z.object({
  title: trimmed(160).optional(),
  content: trimmed(8000).min(1),
  tags: tagList.default([]),
  pinned: z.boolean().default(false),
  sourceTaskId: z.string().min(1).nullable().default(null),
});
export type CreateMemoryInput = z.infer<typeof createMemorySchema>;

export const updateMemorySchema = z
  .object({
    title: trimmed(160).min(1),
    content: trimmed(8000).min(1),
    tags: tagList,
    pinned: z.boolean(),
  })
  .partial();
export type UpdateMemoryInput = z.infer<typeof updateMemorySchema>;

export const orgDesignRequestSchema = z.object({
  description: trimmed(4000).min(10, "describe the business in at least a sentence"),
  size: z.enum(["small", "medium", "large"]).default("small"),
});

const designAgentSchema = z.object({
  key: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "key must be lowercase letters, digits, - or _"),
  name: trimmed(80).min(1),
  title: trimmed(120).min(1),
  reportsTo: z.string().trim().toLowerCase().min(1).nullable().default(null),
  instructions: trimmed(8000).default(""),
  model: trimmed(80).default(""),
});

/** A team to hire in one go. reportsTo may name another key in the batch or an existing agent id. */
export const hireTeamSchema = z.object({
  agents: z.array(designAgentSchema).min(1).max(25),
});
export type HireTeamInput = z.infer<typeof hireTeamSchema>;

export const orgDesignSchema = z.object({
  companyName: trimmed(120).min(1),
  mission: trimmed(4000).default(""),
  rationale: trimmed(4000).default(""),
  agents: hireTeamSchema.shape.agents,
});

const taskRef = z.string().trim().min(1).nullable().default(null);

export const requestHireSchema = z.object({
  name: trimmed(80).min(1),
  title: trimmed(120).min(1),
  /** Agent id of the new hire's manager; defaults to the requesting agent. */
  reportsTo: z.string().min(1).nullable().optional(),
  instructions: trimmed(8000).default(""),
  model: trimmed(80).default(""),
  budgetMonthlyUsd: budgetSchema.default(null),
  reason: trimmed(4000).min(1),
  taskId: taskRef,
});

export const requestBudgetSchema = z.object({
  toUsd: z.number().finite().positive().max(1_000_000),
  reason: trimmed(4000).min(1),
  taskId: taskRef,
});

export const requestDecisionSchema = z.object({
  title: trimmed(200).min(1),
  details: trimmed(20000).min(1),
  taskId: taskRef,
});

export const decideApprovalSchema = z.object({
  note: trimmed(4000).default(""),
});
