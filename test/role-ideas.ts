import type { RoleIdea } from '../shared/schemas/role-ideas.ts';

export const roleIdea = (overrides: Partial<RoleIdea> = {}): RoleIdea => ({
  title: 'Maintenance Technician',
  whyItTransfers: 'Your floor machine repairs show hands-on repair skills.',
  ...overrides,
});

export const roleIdeas = (count: number): RoleIdea[] =>
  Array.from({ length: count }, (_, index) =>
    roleIdea({ title: `Maintenance Technician ${index + 1}` }),
  );
