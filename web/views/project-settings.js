import { api, escapeHtml as esc, fmtAgo } from '../common.js';
import { groupedModelOptions } from '../model-select.js';
import { documentLimit, launchLimit, launchDocument, projectDocument, projectGuidance } from '../project-guidance.js';

import { hostMigration } from './host-migration.js';

const sections = ['Context', 'Directory', 'Development', 'Release', 'Acceptance', 'Host Device Migration'];
const guideKeys = ['context', 'practices', 'test', 'branch', 'acceptance', 'evidence'];
const helperKeys = ['context_inject', 'context_model', 'isolation', 'wiki_mcp', 'auto_publish'];
const releaseKeys = ['live_url', 'expect', 'source_dir', 'source_branch'];

function settingsMarkup(project, graph, options) {
  const { id, path, name } = project;
  const field = (key, label, placeholder, rows = 0, max = 0) => `
    <label class="pj-field">${label}
      ${rows ? `<textarea name="${key}" rows="${rows}" placeholder="${esc(placeholder)}"></textarea>`
        : `<input name="${key}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false" ${max ? `maxlength="${max}"` : ''}>`}
    </label>`;
  const toggle = (key, title, text) => `
    <label class="pj-setting"><span><b>${title}</b><small>${text}</small></span><input name="${key}" type="checkbox"></label>`;
  const list = (key, title, values) => `
    <label class="pj-field">${title}<select name="${key}"><option value="">No preference</option>
    ${values.map(s => `<option>${s}</option>`).join('')}</select></label>`;
  return `
    <a class="pj-back" href="projects">‹ All projects</a>
    <div class="pj-head"><h1>${esc(name)}</h1>
      ${project.lifecycle === 'temporary' ? '<span>Temporary project</span>' : `<button data-pj-launch="${esc(id)}">+ New session</button>`}
    </div>
    <div class="pj-crumb"><code title="${esc(path)}">${esc(path)}</code><span data-pj-live="${esc(id)}"></span></div>
    <div class="pj-tabs" role="tablist" aria-label="Project settings">
      ${sections.map((title, i) => `<button id="pj-tab-${i}" role="tab" aria-selected="${i === 0}" aria-controls="pj-panel-${i}" tabindex="${i ? -1 : 0}">${title}</button>`).join('')}
    </div>
    <fieldset class="pj-form">
      <section>
        <h2>Shared context</h2>
        <p>Give agents the vocabulary, constraints and decisions they need when starting work on this project.</p>
        ${field('context', 'CONTEXT.md', 'Describe the project and its constraints…', 7)}
        ${toggle('context_inject', 'Include in new sessions', 'Add context and project defaults as background information at launch.')}
        <div class="pj-generation">
          <label class="pj-field">Generation model<select name="context_model">${groupedModelOptions(options.models, {
            selected: options.helpers.context_model || '', leading: [{ value: '', label: 'Automatic' }],
          })}</select></label>
          <button data-pj-generate>Generate from repo</button>
        </div>
      </section>
      <section hidden>
        <h2>Repository</h2>
        <p>Existing sessions keep their checkout. A different directory opens a separate project in the launcher.</p>
        <div class="pj-pair">
          <label class="pj-field">Directory for launcher<input name="alternate_path" value="${esc(path)}"></label>
          <label class="pj-field">Run on<select name="launch_device" disabled><option value="">${esc(project.launch_node || project.execution_node || 'Default device')}</option></select></label>
        </div>
        <div class="pj-setting"><small data-placement>${project.launch_node || project.execution_node ? 'Device set by project placement.' : 'Device preference applies to new sessions in this browser.'}</small>
          <button data-pj-add>Use another directory</button></div>
        ${toggle('isolation', 'Multi-session isolation', 'Give each new session its own worktree and branch. Turning this off also disables autonomous deploy.')}
        <div class="pj-warn" data-pj-gap hidden></div>
        ${toggle('wiki_mcp', 'Project knowledge base', 'Make project documentation available to agents through the wiki.')}
        <div class="pj-setting"><span><b>Wiki</b><small data-pj-wiki-status>Build from saved context, session history and repository files.</small></span>
          <button data-pj-wiki>Rebuild wiki</button></div>
        ${graph}
      </section>
      <section hidden>
        <h2>Development practices</h2>
        <p>These defaults are part of the shared context. The test command is a reference for agents and never runs automatically.</p>
        ${field('practices', 'Working agreements', 'Describe the team’s workflow, conventions and tools…', 5)}
        <div class="pj-pair">
          ${field('test', 'Test command', 'npm test')}
          ${list('branch', 'Branch convention', ['One branch per task', 'Use the session branch', 'Ask before branching'])}
        </div>
        <p>Worktree isolation is controlled under Directory.</p>
        <div class="pj-related" data-pj-standards hidden></div>
      </section>
      <section hidden>
        <h2>Release checks</h2>
        <p>Verify a build marker at the live URL. Use the direct deployment URL to avoid cached responses.</p>
        <fieldset data-pj-release disabled>
          <div class="pj-pair">
            ${field('live_url', 'Live URL', 'https://example.com/health', 0, 500)}
            ${field('expect', 'Expected marker', 'Build ID, component or version', 0, 300)}
            ${field('source_dir', 'Source directory', '/path/to/repository', 0, 500)}
            ${field('source_branch', 'Branch', 'main', 0, 200)}
          </div>
          <p>Set both directory and branch to restrict deploys with the Git guardrail hook.</p>
        </fieldset>
        ${toggle('auto_publish', 'Autonomous deploy', options.deployable ? 'Merge and deploy approved work after health checks. Enabling this also turns on isolation.' : 'Only the Supercalm checkout can deploy itself.')}
        <div class="pj-setting"><span><b>Release status</b><small data-pj-release-status role="status">Loading…</small></span>
          <button data-pj-check disabled>Check now</button></div>
      </section>
      <section hidden>
        <h2>Acceptance criteria</h2>
        <p>Save a starting checklist in shared context. Each task keeps its own acceptance decision and evidence.</p>
        ${field('acceptance', 'Checklist · one criterion per line', 'Describe a verifiable outcome…', 5)}
        ${list('evidence', 'Evidence to request', ['Tests and screenshots', 'Test log', 'Before and after', 'Manual review'])}
        <div class="pj-related"><b>Task evidence</b><div data-pj-tasks>Loading open tasks…</div></div>
      </section>
      <section hidden class="pj-migration"></section>
    </fieldset>
    <div class="pj-note" data-pj-excluded hidden>To share these defaults with agents, turn on “Include in new sessions” under Context.</div>
    <details class="pj-launch-preview"><summary>Launch preview</summary>
      <p data-pj-injection></p><pre data-pj-included></pre>
      <div class="pj-note" data-pj-limit hidden></div><pre data-pj-omitted></pre>
    </details>
    <div class="pj-note" data-pj-raw hidden>The defaults section was edited outside this form. Review the complete document under Context before editing individual defaults.</div>
    <div class="pj-foot">
      <span role="status" data-pj-status></span>
      <button data-pj-reset disabled>Discard</button>
      <button class="pj-primary" data-pj-save disabled>Save changes</button>
    </div>`;
}

function releaseStatus(target) {
  if (!target.live_url) return 'No live URL configured';
  if (!target.enabled) return 'Monitoring paused';
  const labels = { ok: 'Current', stale: 'Marker mismatch', down: 'Unreachable' };
  const label = labels[target.last_status] || 'Not checked yet';
  const detail = ['stale', 'down'].includes(target.last_status) ? target.last_detail : '';
  return [label, target.last_checked && 'Checked ' + fmtAgo(target.last_checked) + ' ago', detail].filter(Boolean).join(' · ');
}

function relatedWork(host, url) {
  const tasks = host.querySelector('[data-pj-tasks]');
  api(url + '/tasks/open').then(({ open }) => {
    tasks.innerHTML = open.map(t => {
      const label = esc(t.title) + ' · ' + esc(t.status.replaceAll('_', ' '));
      return t.driven_by_session ? `<a href="session?id=${encodeURIComponent(t.driven_by_session)}">${label} ↗</a>` : `<span>${label}</span>`;
    }).join('') || 'No open tasks. Review evidence in the session for each task.';
  }).catch(() => { tasks.textContent = 'Could not load open tasks.'; });
  const rules = host.querySelector('[data-pj-standards]');
  api(url + '/standards').then(({ standards }) => {
    if (!standards.length) return;
    rules.innerHTML = '<b>Rules saved from Evidence</b>' + standards.map(s => `<span>${esc(s.text)}</span>`).join('');
    rules.hidden = false;
  }).catch(() => { /* Optional evidence module. */ });
}

export async function projectSettings(host, project, graph) {
  const url = 'api/project/' + encodeURIComponent(project.id);
  const post = (path, data) => api(url + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  });
  const [options, { context }] = await Promise.all([api(url + '/helpers'), api(url + '/context')]);
  if (!host.isConnected) return;
  host.classList.add('pj-settings');
  host.innerHTML = settingsMarkup(project, graph, options);
  const $ = selector => host.querySelector(selector);
  const field = name => $(`[name="${name}"]`);
  const get = key => field(key).type === 'checkbox' ? field(key).checked : field(key).value;
  const values = keys => Object.fromEntries(keys.map(k => [k, get(k)]));
  const tabs = [...host.querySelectorAll('[role=tab]')];
  const panels = [...host.querySelectorAll('.pj-form > section')];
  const status = $('[data-pj-status]');
  const release = $('[data-pj-release]');
  const releaseNote = $('[data-pj-release-status]');
  const check = $('[data-pj-check]');
  const generate = $('[data-pj-generate]');
  let target, busy = false, checking = false, checkedSinceEdit = true;
  const device = field('launch_device');
  const preference = 'aios_launch_device_' + project.id;
  device.dataset.preferred = localStorage.getItem(preference) || '';
  let previousDoc = context?.doc ?? '';
  let guide = projectGuidance(previousDoc);
  let helpers = options.helpers;
  let disabledDoc = context?.enabled === 0;

  const migration = hostMigration($('.pj-migration'), url, owner => {
    project.execution_node = owner;
    device.replaceChildren(new Option(owner, ''));
    device.disabled = true;
    $('[data-placement]').textContent = 'Device set by project placement.';
    window.dispatchEvent(new Event('execution-devices-changed'));
    refresh();
  });
  tabs.forEach((tab, i) => {
    panels[i].id = tab.getAttribute('aria-controls');
    panels[i].setAttribute('role', 'tabpanel');
    panels[i].setAttribute('aria-labelledby', tab.id);
    tab.onclick = () => {
      tabs.forEach((other, j) => {
        other.tabIndex = i === j ? 0 : -1;
        other.setAttribute('aria-selected', i === j ? 'true' : 'false');
        panels[j].hidden = i !== j;
      });
      const moving = panels[i].classList.contains('pj-migration');
      host.classList.toggle('pj-migrating', moving);
      migration(moving);
      showExclusion();
    };
    tab.onkeydown = e => {
      const next = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key];
      if (next == null) return;
      e.preventDefault();
      tabs[next].focus();
      tabs[next].click();
    };
  });

  function showExclusion() {
    $('[data-pj-excluded]').hidden = get('context_inject') || (panels[2].hidden && panels[4].hidden);
  }

  function reset() {
    device.value = device.dataset.preferred;
    field('alternate_path').value = project.path;
    for (const key of guideKeys) {
      const input = field(key);
      if (input.tagName === 'SELECT' && guide[key] && ![...input.options].some(o => o.value === guide[key])) {
        input.add(new Option(guide[key], guide[key]));
      }
      input.value = guide[key] || '';
      input.disabled = key !== 'context' && !!guide.raw;
    }
    $('[data-pj-raw]').hidden = !guide.raw;
    for (const key of helperKeys) {
      if (key === 'context_model') field(key).value = helpers[key] || '';
      else field(key).checked = key === 'context_inject' ? !!helpers[key] && !disabledDoc : !!helpers[key];
    }
    field('auto_publish').disabled = !options.deployable;
    if (!options.deployable) field('auto_publish').checked = false;
    if (target) for (const k of releaseKeys) field(k).value = target[k] || '';
    const gap = options.isolation_gap;
    $('[data-pj-gap]').hidden = !gap;
    $('[data-pj-gap]').textContent = gap ? gap + ' live session' + (gap > 1 ? 's still share' : ' still shares') + ' this tree. Relaunch to isolate changes.' : '';
    refresh();
  }

  function changed() {
    const helperPatch = {};
    for (const key of helperKeys) {
      if (field(key).disabled) continue;
      const current = key === 'context_model' ? helpers[key] || '' : !!helpers[key] && !(key === 'context_inject' && disabledDoc);
      if (get(key) !== current) helperPatch[key] = get(key);
    }
    if (helperPatch.auto_publish) helperPatch.isolation = true;
    if (helperPatch.isolation === false) helperPatch.auto_publish = false;
    const releaseChanged = target && releaseKeys.some(k => (target[k] || '') !== get(k));
    const draft = values(guideKeys);
    // Browser textareas normalize CRLF. Keep original line endings for every untouched field.
    for (const k of guideKeys) if (draft[k] === guide[k]?.replace(/\r\n?/g, '\n')) draft[k] = guide[k];
    const doc = projectDocument(draft);
    const changedDevice = !device.disabled && device.value !== device.dataset.preferred;
    const dirty = !!(changedDevice || Object.keys(helperPatch).length || doc !== previousDoc || releaseChanged);
    return { doc, helperPatch, releaseChanged, changedDevice, dirty };
  }

  function refresh(message = '', error = false) {
    showExclusion();
    let dirty = true, valid = false;
    try {
      const changes = changed();
      dirty = changes.dirty;
      const launch = launchDocument(changes.doc);
      const enabled = get('context_inject');
      const split = enabled ? launchLimit : 0;
      $('[data-pj-injection]').textContent = !enabled ? 'Context is disabled for new sessions.' :
        (dirty ? 'After saving, new sessions will receive this background information.' : 'Background information for new sessions');
      $('[data-pj-included]').textContent = launch.slice(0,split);
      $('[data-pj-omitted]').textContent = launch.slice(split);
      const note = $('[data-pj-limit]');
      note.textContent = launch.length > split ? (enabled ? 'Only the first 2,400 characters are included. ' : '') + 'Omitted from launch' : '';
      note.hidden = !note.textContent;
      if (target && !checking) releaseNote.textContent = changes.releaseChanged ? 'Save changes before checking.' :
        checkedSinceEdit ? releaseStatus(target) : 'Settings changed. Check again.';
      check.disabled = checking || !target?.live_url || !!changes.releaseChanged;
      generate.disabled = busy || !!guide.raw || 'context_model' in changes.helperPatch;
      generate.title = 'context_model' in changes.helperPatch ? 'Save the new model first' : 'Preview generated context before saving';
      if (changes.doc.length > documentLimit) throw new Error('Project context and defaults exceed 20,000 characters.');
      if (changes.releaseChanged && !!get('source_dir').trim() !== !!get('source_branch').trim()) throw new Error('Set both source directory and branch or leave both empty.');
      valid = true;
    } catch (e) { message = e.message; error = true; }
    $('.pj-form').toggleAttribute('data-unsaved', dirty);
    status.classList.toggle('pj-error', error);
    status.textContent = message || (dirty ? 'Unsaved changes' : '');
    $('[data-pj-save]').disabled = busy || !dirty || !valid || checking;
    $('[data-pj-reset]').disabled = busy || !dirty || checking;
  }

  $('.pj-form').oninput = e => {
    if (e.target.closest('.pj-migration')) return;
    if (e.target.name === 'isolation' && !e.target.checked) field('auto_publish').checked = false;
    if (e.target.name === 'auto_publish' && e.target.checked) field('isolation').checked = true;
    refresh();
  };
  $('[data-pj-reset]').onclick = reset;
  async function run(label, action) {
    if (busy) return;
    busy = $('.pj-form').disabled = true;
    refresh(label);
    let message, failed = false;
    try { message = await action(); }
    catch (error) { failed = true; message = error.message; }
    finally { busy = $('.pj-form').disabled = false; refresh(message, failed); }
  }
  $('[data-pj-save]').onclick = () => run('Saving…', async () => {
    const { doc, helperPatch, releaseChanged, changedDevice } = changed();
    const enable = disabledDoc && helperPatch.context_inject;
    // Keep each successful response as the new baseline, even if another endpoint fails.
    if (doc !== previousDoc || enable) {
      const response = await post('/context', { doc, expectedDoc: previousDoc, ...(enable ? { enabled: true } : {}) });
      previousDoc = response.context.doc;
      disabledDoc = !response.context.enabled;
      guide = projectGuidance(previousDoc);
    }
    if (releaseChanged) {
      target = (await post('/release', values(releaseKeys))).target;
      checkedSinceEdit = false;
      for (const key of releaseKeys) field(key).value = target[key] || '';
    }
    if (Object.keys(helperPatch).length) {
      const response = await post('/helpers', helperPatch);
      helpers = response.helpers;
      options.isolation_gap = response.isolation_gap;
    }
    if (changedDevice) {
      localStorage.setItem(preference,device.value);
      device.dataset.preferred = device.value;
    }
    reset();
    return 'Changes saved';
  });
  generate.onclick = () => {
    if (get('context') && !confirm('Replace the context draft with a generated preview? Your saved context stays unchanged until you save.')) return;
    run('Generating preview…', async () => {
      const result = await post('/context/generate', { preview: true, expectedDoc: previousDoc });
      field('context').value = result.context.doc;
      return 'Preview ready. Review the draft before saving.';
    });
  };
  $('[data-pj-wiki]').onclick = async e => {
    const button = e.currentTarget;
    const note = $('[data-pj-wiki-status]');
    button.disabled = true;
    note.textContent = 'Rebuilding…';
    try { await post('/wiki/rebuild', {}); note.textContent = 'Wiki rebuilt'; }
    catch (error) { note.textContent = error.message; }
    finally { button.disabled = false; }
  };
  check.onclick = async () => {
    checking = check.disabled = release.disabled = true;
    releaseNote.textContent = 'Checking…';
    refresh();
    try {
      target = (await post('/release/check', {})).target;
      checkedSinceEdit = true;
      checking = false;
      refresh('Check complete');
    } catch (e) {
      checking = false;
      refresh(e.message, true);
    } finally { release.disabled = false; }
  };
  reset();
  relatedWork(host, url);
  api(url + '/release').then(data => {
    target = data.target;
    for (const key of releaseKeys) field(key).value = target[key] || '';
    release.disabled = false;
    refresh();
  }).catch(e => { releaseNote.textContent = 'Release settings unavailable · ' + e.message; });
}
