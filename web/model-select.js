// One renderer for every model picker. Providers are category headings; the option text is only the
// model name, so menus read "Codex → GPT-5.6 Sol" instead of repeating "Codex / …" on every row.

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function regexEscape(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function modelProviderLabel(model) {
  const raw = String(model?.providerLabel || model?.provider || 'Other');
  return raw === 'api' ? 'API' : raw.replace(/(^|[-_\s])([a-z])/g, (_, sep, char) => sep + char.toUpperCase());
}

export function modelOptionLabel(model, provider = modelProviderLabel(model)) {
  if (typeof model === 'string') return model;
  let label = String(model?.modelLabel || model?.label || model?.id || '');
  label = label.replace(new RegExp(`^${regexEscape(provider)}\\s*(?:/|:)\\s*`, 'i'), '');
  label = label.replace(new RegExp(`^${regexEscape(provider)}\\s+`, 'i'), '');
  if (model?.vision && !/\(\s*vision\s*\)$/i.test(label)) label += ' (vision)';
  return label;
}

export function groupedModelOptions(models, {
  selected = '',
  leading = [],
  custom = true,
  groupOrder = null,
} = {}) {
  const normalized = (models || []).map((model) => typeof model === 'string'
    ? { id: model, label: model, provider: 'other', providerLabel: 'Other' }
    : model).filter((model) => model?.id);
  const allIds = new Set(normalized.map((model) => String(model.id)));
  // Provider catalogs often expose aliases for the same visible model (subscription id, API id,
  // dated id). A picker is for choosing a model, not an auth route: show each provider/name once,
  // preferring the currently-selected alias so reopening the menu never changes its value.
  const byDisplay = new Map();
  for (const model of normalized) {
    const provider = modelProviderLabel(model);
    const key = `${provider.toLowerCase()}|${modelOptionLabel(model, provider).toLowerCase().replace(/\s+/g, ' ').trim()}`;
    const current = byDisplay.get(key);
    if (!current || String(model.id) === String(selected)) byDisplay.set(key, model);
  }
  const unique = [...byDisplay.values()];
  const groups = new Map();
  for (const model of unique) {
    const provider = modelProviderLabel(model);
    if (!groups.has(provider)) groups.set(provider, []);
    groups.get(provider).push(model);
  }
  const lead = [...leading];
  if (custom && selected && !allIds.has(String(selected)) && !lead.some((item) => String(item.value) === String(selected))) {
    lead.push({ value: selected, label: `${selected} · custom` });
  }
  let html = lead.map((item) => {
    const value = String(item.value ?? item.id ?? '');
    const label = item.label ?? item.modelLabel ?? value;
    return `<option value="${esc(value)}" ${value === String(selected) ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('');
  const order = typeof groupOrder === 'function'
    ? [...groups.keys()].sort(groupOrder)
    : Array.isArray(groupOrder)
      ? [...groups.keys()].sort((a, b) => {
          const ai = groupOrder.indexOf(a);
          const bi = groupOrder.indexOf(b);
          return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
        })
      : [...groups.keys()];
  for (const provider of order) {
    html += `<optgroup label="${esc(provider)}">`;
    html += groups.get(provider).map((model) => {
      const value = String(model.id);
      const full = String(model.label || model.modelLabel || model.id);
      return `<option value="${esc(value)}" ${value === String(selected) ? 'selected' : ''} title="${esc(full)}">${esc(modelOptionLabel(model, provider))}</option>`;
    }).join('');
    html += '</optgroup>';
  }
  return html;
}

export function compactModelLabel(model, fallback = '') {
  return String((model && modelOptionLabel(model)) || fallback)
    .replace(/^(Codex|Claude Code|Claude|Pi)\s*\/\s*/i, '').replace(/\s*\(\s*vision\s*\)\s*$/i, '');
}

// Normalize the controller's shared catalog to the same launch metadata as
// device agents. A missing saved route must be explicitly replaced.
export function canvasAgent(agent, models = []) {
  const model = agent?.model || 'spark';
  const entry = models.find(m => m.id === model);
  return { ...agent, workspace: 'canvas', model, models, modelLabel: entry?.modelLabel || model,
    defaultEffort: agent?.effort ?? entry?.defaultEffort, efforts: entry?.efforts || [] };
}

// Launch, setup and parallel runs use the same provider groups and reasoning
// levels. Keep a supported effort when switching models within one agent.
export function modelPicker(model, effort) {
  let agent;
  const current = () => agent?.models?.find(m => m.id === model.value);
  function levels(preferred) {
    const entry = current();
    const choices = entry?.efforts ?? (agent.workspace === 'canvas' ? [] : agent.efforts || []);
    const selected = [preferred, entry?.defaultEffort, agent.defaultEffort].find(level => choices.includes(level));
    effort.replaceChildren(...choices.map(value => new Option(value, value, false, value === selected)));
    effort.closest('label').hidden = !choices.length;
    model.title = entry?.modelLabel || entry?.label || '';
  }
  function set(tool) {
    agent = tool;
    const models = tool.models || [], selected = tool.model || '';
    const strict = tool.workspace === 'canvas';
    model.innerHTML = groupedModelOptions(models, { selected, custom: !strict,
      leading: !strict && !models.length && !selected ? [{value:'',label:'Default'}] : [] });
    if (strict && !models.some(m => m.id === selected)) {
      model.prepend(new Option('Choose an available model…', '', true, true));
      model.options[0].disabled = true;
    }
    levels(tool.defaultEffort);
  }
  return { set, levels, current, values: () => ({ model: model.value, effort: effort.value || null }) };
}
