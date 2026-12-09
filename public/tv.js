import { $, h, ago, healthStrip, icon } from './common.js';

function tickClock() {
  const d = new Date();
  $('#clock').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('#date').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

async function load() {
  try {
    const res = await fetch('/api/view?mode=tv', { cache: 'no-store' });
    const s = await res.json();
    if (!res.ok) throw new Error(s.error || res.statusText);
    const down = s.apps.filter((a) => !a.up);
    $('#sum').textContent = down.length ? (down.length <= 2 ? `${down.map((a) => a.name).join(' and ')} ${down.length === 1 ? 'needs' : 'need'} a look` : `${down.length} apps need a look`) : "Everything's running";
    $('#sum').classList.toggle('bad', !!down.length);
    $('#sum-sub').textContent = `${s.apps.length - down.length} of ${s.apps.length} apps running`;
    $('#health').replaceChildren(...healthStrip(s.envs, { showName: true }));
    // Problems first, then everything else in Panel's order.
    const apps = [...down, ...s.apps.filter((a) => a.up)];
    $('#grid').replaceChildren(...apps.map((a) => h('li', { class: `tv-tile ${a.up ? 'up' : a.status === 'down' ? 'down' : 'partial'}` },
      icon(a, 36),
      h('span', {},
        h('span', { class: 'tv-name', text: a.name }),
        h('span', { class: 'tv-sub' },
          h('span', { class: 'dot' }),
          h('span', { class: 'tv-desc', text: a.up ? (a.description || 'Running') : a.status === 'down' ? 'Stopped' : 'Not answering' }),
        ),
      ),
      a.update ? h('span', { class: 'badge', text: 'Update' }) : null,
    )));
    const x = s.extras || {};
    const bits = [];
    if (x.ollama) bits.push(['Ollama', x.ollama.models.length ? x.ollama.models.join(', ') : 'idle']);
    if (x.vpn) bits.push(['VPN', x.vpn.connected.length ? x.vpn.connected.join(', ') : 'nobody connected']);
    if (x.backups) {
      const last = x.backups.tasks.map((t) => t.lastRun).filter(Boolean).sort().pop();
      bits.push(['Backups', x.backups.ok ? `last ran ${ago(last)}` : 'need a look', x.backups.ok ? '' : 'bad']);
    }
    $('#extras').replaceChildren(...bits.map(([k, v, cls]) => h('span', { class: `tv-extra ${cls || ''}` }, h('b', { text: k }), ` ${v}`)));
  } catch (e) {
    $('#sum').textContent = 'No signal';
    $('#sum-sub').textContent = e.message;
  }
}

tickClock();
setInterval(tickClock, 10000);
load();
setInterval(load, 15000);
