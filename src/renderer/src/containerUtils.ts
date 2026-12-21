// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { ContainerAction, ContainerSummary } from '../../types';

export function filterContainers(containers: ContainerSummary[], query: string, namespace: string, runningOnly: boolean): ContainerSummary[] {
  const search = query.trim().toLocaleLowerCase();
  return containers.filter((container) => {
    if (namespace === '#none' && container.namespace !== null) return false;
    if (namespace !== '*' && namespace !== '#none' && container.namespace !== namespace) return false;
    if (runningOnly && container.state !== 'running') return false;
    return [container.name, container.id, container.image, container.imageId, ...container.imageAliases, container.project, container.namespace, container.status]
      .some((value) => value?.toLocaleLowerCase().includes(search));
  });
}

export function eligibleContainers(containers: ContainerSummary[], action: ContainerAction): ContainerSummary[] {
  return containers.filter((container) => {
    switch (action) {
      case 'start': return ['created', 'exited'].includes(container.state);
      case 'stop':
      case 'restart':
      case 'pause': return container.state === 'running';
      case 'unpause': return container.state === 'paused';
      case 'remove': return true;
    }
  });
}

export function groupContainers(containers: ContainerSummary[]): { key: string; project: string | null; namespace: string | null; containers: ContainerSummary[] }[] {
  const groups = new Map<string, { key: string; project: string | null; namespace: string | null; containers: ContainerSummary[] }>();
  for (const container of containers) {
    const key = container.project ? `${container.namespace ?? ''}\0${container.project}` : `container\0${container.id}`;
    const group = groups.get(key);
    if (group) group.containers.push(container);
    else groups.set(key, { key, project: container.project, namespace: container.namespace, containers: [container] });
  }
  return [...groups.values()];
}
