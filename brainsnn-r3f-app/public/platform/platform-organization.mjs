// Organization views: who has access (Team), what happened (Audit log), and deleting a project's data.
// They work on the live API and in the sandbox alike (docs/enterprise-readiness.md).
import { state, api, can, go, needConnection, actAs, ROLE_LABELS, createIdempotencyKey } from './platform.mjs';
import { h, clear, add, toast, explain, fmtWhen } from './platform-dom.mjs';

const ROLE_RIGHTS = [
  ['reader', 'Reads projects, sources and processing results.'],
  ['editor', 'Also records sites: sources, revisions, evidence, changes and trials.'],
  ['reviewer', 'Also confirms evidence and approves or rejects changes.'],
  ['admin', 'Also issues and revokes keys, reads the audit log and deletes projects.'],
];

const AUDIT_WORDS = {
  'key.created': 'issued a key', 'key.revoked': 'revoked a key', 'key.bootstrapped': 'installed the first key',
  'project.exported': 'exported a project', 'project.deleted': 'deleted a project', 'project.objects-deleted': 'removed a deleted project\'s stored files',
  'project.created': 'started a project', 'source.retained': 'added a source', 'revision.recorded': 'recorded a revision', 'evidence.recorded': 'added evidence',
  'evidence.reviewed': 'reviewed evidence', 'change.proposed': 'proposed a change', 'change.approved': 'approved a change', 'change.rejected': 'rejected a change',
  'change.implemented': 'marked a change done on site', 'change.verified': 'verified a change', 'trial.recorded': 'recorded a trial',
};

function head(eyebrow, title, lead) {
  return h('header', { class: 'pf-view-head' }, h('div', {}, h('p', { class: 'pf-eyebrow', text: eyebrow }), h('h1', { text: title }), h('p', { class: 'pf-muted', text: lead })));
}

function adminOnly(main, what) {
  add(main, h('div', { class: 'pf-empty' }, h('h2', { text: `Only an admin key can see ${what}` }),
    h('p', { text: `You are connected as ${ROLE_LABELS[state.me?.actor?.role] || 'someone'}.` }),
    state.mode === 'sandbox' ? h('button', { type: 'button', class: 'pf-primary', onclick: () => actAs('admin'), text: 'Act as the admin' }) : null));
}

// ---------------------------------------------------------------- team

export async function renderTeam(main) {
  add(main, head('Team', 'Who can reach this workspace.', 'Everyone with a key, their role and whether their access is live. Issue and revoke keys under Keys.'));
  if (!state.mode) { needConnection(main, 'your team'); return; }
  if (!can('keys:manage')) { adminOnly(main, 'the team'); return; }
  const card = h('div', { class: 'pf-card', 'aria-live': 'polite' });
  add(main, card, h('div', { class: 'pf-card pf-roles' }, h('h2', { text: 'What each role can do' }),
    h('dl', { class: 'pf-role-list' }, ROLE_RIGHTS.flatMap(([role, rights]) => [h('dt', { text: ROLE_LABELS[role] || role }), h('dd', { text: rights })]))));
  try {
    const { keys } = await api().listKeys();
    const people = new Map();
    for (const key of keys) {
      const person = people.get(key.actor_id) || { name: key.actor_name, role: key.role, live: 0, latest: null, ended: 0 };
      const live = !key.revoked_at && Date.parse(key.expires_at) > Date.now();
      if (live) { person.live++; if (!person.latest || key.expires_at > person.latest) person.latest = key.expires_at; } else person.ended++;
      people.set(key.actor_id, person);
    }
    const rows = [...people.values()].sort((a, b) => (b.live > 0) - (a.live > 0) || a.name.localeCompare(b.name)).map(p =>
      h('tr', {}, h('td', {}, h('strong', { text: p.name })), h('td', { text: ROLE_LABELS[p.role] || p.role }),
        h('td', {}, p.live ? h('span', { class: 'pf-ok', text: `${p.live} live key${p.live > 1 ? 's' : ''}` }) : h('span', { class: 'pf-faint', text: 'No live key' })),
        h('td', { text: p.latest ? fmtWhen(p.latest) : '—' }), h('td', { class: 'pf-faint', text: p.ended ? `${p.ended} revoked or expired` : '' })));
    const live = [...people.values()].filter(p => p.live).length;
    add(clear(card), h('h2', { text: `${live} of ${people.size} people have live access` }),
      h('div', { class: 'pf-table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Team' },
        h('table', { class: 'pf-table' }, h('thead', {}, h('tr', {}, ['Person', 'Role', 'Access', 'Access ends', 'History'].map(t => h('th', { scope: 'col', text: t })))), h('tbody', {}, rows))),
      h('div', { class: 'pf-actions' }, h('a', { class: 'pf-secondary', href: '#/keys', text: 'Issue or revoke keys' }), h('a', { class: 'pf-link', href: '#/audit', text: 'See the audit log' })));
  } catch (error) { add(clear(card), explain(error)); }
}

// ---------------------------------------------------------------- audit log

const csvCell = value => { const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value); return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };

/** CSV of audit entries, one row each, for a compliance reviewer's spreadsheet. */
export function auditCsv(entries) {
  const header = ['at', 'category', 'type', 'actor_id', 'actor_name', 'actor_role', 'project_id', 'resource_id', 'detail'];
  const rows = entries.map(e => [e.at, e.category, e.type, e.actor?.id, e.actor?.name, e.actor?.role, e.project_id, e.resource_id, e.detail].map(csvCell).join(','));
  return [header.join(','), ...rows].join('\n') + '\n';
}

function describe(entry) {
  const d = entry.detail || {};
  if (entry.type === 'project.deleted') return `“${d.title}”: ${d.sources} sources, ${d.records} records, ${d.events} history entries`;
  if (entry.type === 'project.objects-deleted') return d.failed ? `${d.removed} removed, ${d.failed} could not be removed` : `${d.removed} stored files removed`;
  if (entry.type === 'project.exported') return `${d.sources} sources`;
  if (entry.type.startsWith('key.')) return d.role ? `${ROLE_LABELS[d.role] || d.role} key` : d.key_id || '';
  return entry.resource_id && entry.resource_id !== entry.project_id ? entry.resource_id : '';
}

export async function renderAudit(main) {
  add(main, head('Audit log', 'Everything that changed, and who did it.', 'Keys issued and revoked, exports, deletions and every project record, newest first. Download it for your own records.'));
  if (!state.mode) { needConnection(main, 'the audit log'); return; }
  if (!can('audit:read') && !can('keys:manage')) { adminOnly(main, 'the audit log'); return; }
  const loaded = [];
  let next = null, filter = 'all';
  const body = h('tbody', {});
  const count = h('p', { class: 'pf-muted', role: 'status' });
  const more = h('button', { type: 'button', class: 'pf-secondary', text: 'Load older entries' });
  const select = h('select', { class: 'pf-input', 'aria-label': 'Show' },
    [['all', 'Everything'], ['security', 'Access and data'], ['project', 'Project records']].map(([value, label]) => h('option', { value, text: label })));
  const download = h('button', { type: 'button', class: 'pf-secondary', text: 'Download CSV' });
  const draw = () => {
    const shown = loaded.filter(e => filter === 'all' || e.category === filter);
    clear(body);
    add(body, ...shown.map(e => h('tr', {},
      h('td', { class: 'pf-mono', text: fmtWhen(e.at) }),
      h('td', {}, h('strong', { text: e.actor?.name || 'Unknown' }), h('div', { class: 'pf-faint', text: ROLE_LABELS[e.actor?.role] || e.actor?.role || '' })),
      h('td', { text: AUDIT_WORDS[e.type] || e.type }),
      h('td', { class: 'pf-faint', text: describe(e) }),
      h('td', {}, e.project_id && e.type !== 'project.deleted' && e.type !== 'project.objects-deleted' ? h('a', { href: `#/projects/${e.project_id}`, class: 'pf-mono', text: e.project_id }) : h('span', { class: 'pf-mono pf-faint', text: e.project_id || '' })))));
    count.textContent = `${shown.length} of ${loaded.length} loaded entries${next ? '; older entries are available' : ''}.`;
    more.hidden = !next;
  };
  const load = async () => {
    more.disabled = true;
    try { const page = await api().audit(next); loaded.push(...page.entries); next = page.next; draw(); }
    catch (error) { toast(error.message, 'warn'); }
    finally { more.disabled = false; }
  };
  more.addEventListener('click', load);
  select.addEventListener('change', () => { filter = select.value; draw(); });
  download.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([auditCsv(loaded)], { type: 'text/csv' }));
    const a = h('a', { href: url, download: `brainsnn-audit-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  add(main, h('div', { class: 'pf-card' },
    h('div', { class: 'pf-actions pf-audit-tools' }, h('label', {}, h('span', { class: 'pf-label', text: 'Show' }), select), download),
    count,
    h('div', { class: 'pf-table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Audit log' },
      h('table', { class: 'pf-table' }, h('thead', {}, h('tr', {}, ['When', 'Who', 'What', 'Detail', 'Project'].map(t => h('th', { scope: 'col', text: t })))), body)),
    h('div', { class: 'pf-actions' }, more)));
  await load();
}

// ---------------------------------------------------------------- deleting a project

/** A danger zone for the project page. Shown only to a key with project:delete; the title must be typed exactly. */
export function deleteSection(project) {
  if (!can('project:delete')) return null;
  const input = h('input', { class: 'pf-input', name: 'confirm_title', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'pf-delete-help' });
  const button = h('button', { type: 'submit', class: 'pf-danger-button', disabled: true, text: 'Delete this project' });
  let pending = null;
  input.addEventListener('input', () => { button.disabled = input.value !== project.title; });
  const form = h('form', { class: 'pf-card pf-danger-zone', 'aria-label': 'Delete this project' },
    h('h2', { text: 'Delete this project' }),
    h('p', { id: 'pf-delete-help', class: 'pf-muted', text: `Permanently deletes its sources, records, history and stored files. The audit log keeps a record that it was deleted, by whom and when. Type “${project.title}” to confirm.` }),
    h('label', {}, h('span', { class: 'pf-label', text: 'Project title' }), input),
    h('div', { class: 'pf-actions' }, button));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled || input.value !== project.title) return;
    button.disabled = true;
    try {
      // One idempotency key per confirmed attempt: a retry after a lost response replays instead of failing.
      pending = pending || createIdempotencyKey();
      const { deleted } = await api().deleteProject(project.id, { confirm_title: input.value }, { idempotencyKey: pending });
      toast(`Deleted “${deleted.title}”: ${deleted.sources} sources and ${deleted.records} records.`, 'ok');
      go('#/projects');
    } catch (error) { toast(error.message, 'warn'); button.disabled = input.value !== project.title; }
  });
  return form;
}
