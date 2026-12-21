import { z } from 'zod';
import data from './config/models.json' with { type: 'json' };

// A Hugging Face repository id: owner/name. "." and ".." segments are refused so the id is safe inside a URL path.
const Repo = z
  .string()
  .max(96)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/)
  .refine((repo) => !repo.includes('..') && !repo.endsWith('/.'), 'not a repository id');

// Names and labels are the only display text of the model catalog, so they hold no markup characters.
const Text = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[^<>&]*$/);

// "orig" and "gguf-<quant>" are the ids the models job gives to the base repository and to GGUF files.
const VariantId = z
  .string()
  .regex(/^[a-z0-9-]{1,24}$/)
  .refine((id) => id !== 'orig' && !id.startsWith('gguf-'), 'reserved version id');

const Quant = z.string().regex(/^[A-Za-z0-9_]{2,12}$/);

const Model = z.object({
  repo: Repo,
  name: Text,
  quantized: z.array(z.object({ id: VariantId, label: Text, repo: Repo })).max(6).optional(),
  gguf: z.object({ repo: Repo, quants: z.array(Quant).min(1).max(12).optional() }).optional(),
});

const Config = z
  .object({ ggufQuants: z.array(Quant).min(1).max(12), models: z.array(Model).min(1).max(40) })
  .superRefine((config, ctx) => {
    const repos = new Set<string>();
    const once = (repo: string, path: Array<string | number>) => {
      if (repos.has(repo)) ctx.addIssue({ code: 'custom', message: `duplicate repo: ${repo}`, path });
      repos.add(repo);
    };
    config.models.forEach((model, i) => {
      once(model.repo, ['models', i, 'repo']);
      const ids = new Set<string>();
      (model.quantized ?? []).forEach((q, j) => {
        once(q.repo, ['models', i, 'quantized', j, 'repo']);
        if (ids.has(q.id)) ctx.addIssue({ code: 'custom', message: `duplicate version id: ${q.id}`, path: ['models', i, 'quantized', j, 'id'] });
        ids.add(q.id);
      });
      if (model.gguf) once(model.gguf.repo, ['models', i, 'gguf', 'repo']);
    });
  });

export type ModelConfig = z.infer<typeof Config>;
export type ModelConfigEntry = ModelConfig['models'][number];

/** Reads a model list. Throws with the path of every value that breaks a rule. */
export function parseModelConfig(raw: unknown): ModelConfig {
  const parsed = Config.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
  throw new Error(`models.json: ${issues.join('; ')}`);
}

/** The models the catalog is built from. config/models.json is the only place they are listed. */
export const MODEL_CONFIG: ModelConfig = parseModelConfig(data);
