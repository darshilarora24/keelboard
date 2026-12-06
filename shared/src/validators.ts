import { z } from "zod";
import { AGENT_STATUSES, TASK_STATUSES } from "./types.js";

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

export const updateCompanySchema = createCompanySchema.pick({ name: true, mission: true }).partial();

export const createAgentSchema = z.object({
  name: trimmed(80).min(1),
  title: trimmed(120).min(1),
  reportsTo: z.string().min(1).nullable().default(null),
  instructions: trimmed(8000).default(""),
  model: trimmed(80).default(""),
});
export type CreateAgentInput = z.infer<typeof createAgentSchema>;

export const updateAgentSchema = z
  .object({
    name: trimmed(80).min(1),
    title: trimmed(120).min(1),
    reportsTo: z.string().min(1).nullable(),
    instructions: trimmed(8000),
    model: trimmed(80),
    status: z.enum(AGENT_STATUSES),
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
