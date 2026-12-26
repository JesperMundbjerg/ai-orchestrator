import { modelLabel } from "../../shared/models.ts";
import type { WorldAgent } from "../../shared/types.ts";

/** Whether a name says which version: a number outside a trailing note such as "(1M)". */
const hasVersion = (name: string) => /\d/.test(name.replace(/\([^)]*\)/g, ""));

/** What an agent runs on, as its panel says it: "Opus 5.6" and "medium effort". What nobody reported is said to be unknown, never filled in. */
export function runsOn({ model, effort }: Pick<WorldAgent, "model" | "effort">): { model: string; effort: string } {
  return {
    model: model ? versioned(model) : "model not known yet",
    effort: effort?.current ? `${effort.current} effort` : "effort not known yet",
  };
}

/** Beside a model's name where the effort has no room: the model's id and the effort, each only when it is known. */
export function runsOnTitle({ model, effort }: Pick<WorldAgent, "model" | "effort">): string | undefined {
  return [model?.id, effort?.current && `${effort.current} effort`].filter(Boolean).join(" · ") || undefined;
}

/** The model's label when it carries the version, else the name its id gives; an id such as "opus" has none to give. */
function versioned({ id, label }: { id: string; label: string }): string {
  if (hasVersion(label)) return label;
  const fromId = modelLabel(id);
  return hasVersion(fromId) ? fromId : `${label || fromId} (version not known yet)`;
}
