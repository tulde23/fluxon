import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { Frameworks, HookIds, NumberSources, Platforms } from '../src/project/project.ts';
import { ProjectSchema } from '../src/project/projectSchema.ts';

type Node = { readonly properties?: Record<string, Node>; readonly additionalProperties?: boolean | Node; readonly oneOf?: readonly Node[]; readonly items?: Node; readonly enum?: readonly unknown[] };

/** Every closed object in the schema, as its sorted key list. */
function closedObjects(node: Node, found: string[] = []): string[] {
  if (node.properties && node.additionalProperties === false) {
    found.push(Object.keys(node.properties).sort().join(','));
  }

  for (const child of [...Object.values(node.properties ?? {}), ...(node.oneOf ?? []), ...(typeof node.additionalProperties === 'object' ? [node.additionalProperties] : []), ...(node.items ? [node.items] : [])]) {
    closedObjects(child, found);
  }

  return found;
}

describe('fluxon.yaml\'s schema, for the editor', () => {
  // Every key list the loader reads (entries and partsOf with a list), read from its source.
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'project', 'project.ts'), 'utf8');
  const loaderLists = [...source.matchAll(/(?:entries\(ctx, [^,]+, |partsOf\(ctx, entry, )\[([^\]]+)\]/g)].map((match) =>
    [...match[1]!.matchAll(/'([^']+)'/g)].map((key) => key[1]!).sort().join(','),
  );
  const schemaLists = new Set(closedObjects(ProjectSchema as unknown as Node));

  it('has an object for every set of keys the loader accepts, and no other', () => {
    expect(loaderLists.length).toBeGreaterThan(8);

    for (const list of loaderLists) {
      expect(schemaLists, `the loader reads { ${list} }`).toContain(list);
    }

    // Hooks are read from HookIds rather than a literal list.
    const known = new Set([...loaderLists, [...HookIds].sort().join(',')]);

    for (const list of schemaLists) {
      expect(known, `the schema offers { ${list} }`).toContain(list);
    }
  });

  it('offers the loader\'s choices', () => {
    const app = (ProjectSchema.properties.apps.additionalProperties as unknown as Node).properties!;

    expect(app.framework!.enum).toEqual([...Frameworks]);
    expect(ProjectSchema.properties.versions.properties.numbers.enum).toEqual([...NumberSources]);

    const recipe = (ProjectSchema.properties.recipes.additionalProperties as unknown as Node).oneOf![1]!.properties!;

    expect(recipe.platform!.enum).toEqual([...Platforms]);
  });
});
