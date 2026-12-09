// Builds the list of apps (Arcane projects) across every environment.
import { cfg } from './config.js';
import { call, environments, getRoot, list } from './arcane.js';
import * as settings from './settings.js';

// open-webui -> Open Webui (until Fill in details finds the real name)
export const pretty = (n) => String(n).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const statusOf = (running, total) => (total > 0 && running >= total ? 'up' : running > 0 ? 'partial' : 'down');

export const keyOf = (envId, projectId) => `${envId}~${projectId}`;

function linksFor(project, containers, linkHost) {
  const urls = (project.urls || []).map((u) => (typeof u === 'string' ? { url: u } : u)).filter((u) => u?.url);
  if (urls.length) return urls;
  if (!linkHost) return [];
  const ports = new Set();
  for (const c of containers) {
    for (const p of c.ports || []) {
      const pub = p.publicPort ?? p.PublicPort;
      if (pub && (p.type || p.Type || 'tcp') !== 'udp') ports.add(pub);
    }
  }
  const lowest = [...ports].sort((a, b) => a - b)[0];
  return lowest ? [{ url: `http://${linkHost}:${lowest}`, label: `:${lowest}` }] : [];
}

async function envApps(env) {
  const r = await getRoot();
  const b = `${r}/${env.id}`;
  const [projectsBody, containersBody] = await Promise.all([
    call(`${b}/projects?limit=500&sort=name&order=asc`),
    // Sorting by CPU makes Arcane attach a live resource sample to each container.
    call(`${b}/containers?limit=500&sort=cpuUsage&order=desc`).catch(() =>
      call(`${b}/containers?limit=500`).catch(() => ({ data: [] })),
    ),
  ]);

  const byProject = new Map();
  for (const c of list(containersBody)) {
    const k = c.labels?.['com.docker.compose.project'] || c.labels?.['io.podman.compose.project'];
    if (!k) continue;
    if (!byProject.has(k)) byProject.set(k, []);
    byProject.get(k).push(c);
  }

  return list(projectsBody)
    .filter((p) => !p.isArchived)
    .filter((p) => !cfg.hide.has(String(p.name).toLowerCase()))
    .map((p) => {
      const cs = byProject.get(p.composeName || p.name) || byProject.get(p.name) || [];
      let cpu = null;
      let mem = null;
      let memLimit = null;
      for (const c of cs) {
        const s = c.resourceSample;
        if (!s) continue;
        cpu = (cpu ?? 0) + (s.cpuPercent || 0);
        mem = (mem ?? 0) + (s.memoryUsageBytes || 0);
        memLimit = Math.max(memLimit ?? 0, s.memoryLimitBytes || 0);
      }
      const running = p.runningCount ?? 0;
      const total = p.serviceCount ?? 0;
      let status = statusOf(running, total);
      const unhealthy = cs.filter((c) => /unhealthy/i.test(c.status || '')).map((c) => (c.names?.[0] || c.name || '').replace(/^\//, ''));
      if (status === 'up' && unhealthy.length) status = 'partial';
      const u = p.updateInfo;
      const key = keyOf(env.id, p.id);
      const meta = settings.get().meta[key] || {};
      const links = linksFor(p, cs, env.linkHost);
      if (meta.link) {
        const rest = links.filter((l) => l.url !== meta.link);
        links.splice(0, links.length, { url: meta.link }, ...rest);
      }
      const ports = [...new Set(cs.flatMap((c) => (c.ports || []).filter((x) => (x.type || 'tcp') !== 'udp').map((x) => x.publicPort ?? x.PublicPort)).filter(Boolean))].sort((a, b) => a - b);
      return {
        key,
        id: p.id,
        envId: env.id,
        envName: env.name,
        name: p.name,
        title: meta.title || pretty(p.name),
        status,
        running,
        total,
        unhealthy,
        icon: meta.icon || p.iconDarkUrl || p.iconLightUrl || null,
        description: meta.description || null,
        links,
        linkHost: env.linkHost || null,
        ports,
        images: [...new Set(cs.map((c) => c.image).filter(Boolean))],
        services: cs.map((c) => c.labels?.['com.docker.compose.service']).filter(Boolean),
        cpu,
        mem,
        memLimit,
        update: u ? { has: !!u.hasUpdate, count: u.imagesWithUpdates || 0, checkedAt: u.lastCheckedAt || null } : null,
        tags: (p.tags || []).map((t) => (typeof t === 'string' ? t : t.name)).filter(Boolean),
      };
    });
}

// Returns { envs, apps, errors }
export async function collect() {
  const envs = await environments();
  const errors = [];
  const results = await Promise.all(
    envs.map((e) =>
      envApps(e).catch((err) => {
        errors.push({ envId: e.id, envName: e.name, error: err.message });
        return [];
      }),
    ),
  );
  return { envs, apps: results.flat(), errors };
}
