import { $, h, icon } from './common.js';

const hour = new Date().getHours();
$('#greet').textContent = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

async function load() {
  try {
    const res = await fetch('/api/view?mode=family', { cache: 'no-store' });
    const s = await res.json();
    if (!res.ok) throw new Error(s.error || res.statusText);
    const msg = $('#msg');
    msg.hidden = !!s.apps.length;
    msg.textContent = 'Nothing here yet.';
    $('#groups').replaceChildren(
      ...s.groups.map((g) => {
        const apps = s.apps.filter((a) => a.group === g);
        if (!apps.length) return null;
        return h('section', { class: 'group' },
          h('div', { class: 'group-head' }, h('h3', { text: g })),
          h('ul', { class: 'door-grid' },
            apps.map((a) => h('li', {},
              h(a.up ? 'a' : 'span', { class: `door${a.up ? '' : ' resting'}`, href: a.up ? a.link : null, target: a.up ? '_blank' : null, rel: 'noopener' },
                icon(a, 52),
                h('span', { class: 'door-name', text: a.name }),
                h('span', { class: 'door-sub', text: a.up ? (a.description || '') : 'Resting right now' }),
              ),
            )),
          ),
        );
      }).filter(Boolean),
    );
  } catch (e) {
    $('#msg').hidden = false;
    $('#msg').textContent = `Can't load the House right now (${e.message}).`;
  }
}

load();
setInterval(() => { if (!document.hidden) load(); }, 30000);
