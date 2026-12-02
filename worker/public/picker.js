import { chipLabel, detail, isPlace, suggest } from './places.js';
import { esc } from './ui.js';

/**
 * A type-to-search box that collects airports (and, with `places`, cities'
 * states, countries, continents, Anywhere) as removable chips.
 * `max: 1` makes it a single choice that the next pick replaces.
 */
export function picker(root, { data, picks = [], places = true, max = Infinity, placeholder = '', onChange = () => {} }) {
  root.classList.add('picker');
  root.innerHTML = `<div class="picks"></div>
    <input type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="${esc(placeholder)}" role="combobox" aria-expanded="false">
    <ul class="suggest" role="listbox" hidden></ul>`;
  const chips = root.querySelector('.picks');
  const input = root.querySelector('input');
  const list = root.querySelector('.suggest');
  let current = [...picks];
  let options = [];
  let active = 0;

  const chipText = (p) => (isPlace(p) ? `${chipLabel(data, p)} · ${data.places[p]?.airports.length ?? 0}` : chipLabel(data, p));

  function renderChips() {
    chips.innerHTML = current
      .map((p, i) => `<span class="pick${isPlace(p) ? ' place' : ''}" title="${esc(detail(data, p))}">${esc(chipText(p))}<button type="button" data-i="${i}" aria-label="Remove ${esc(chipLabel(data, p))}">×</button></span>`)
      .join('');
  }

  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  }

  function renderList() {
    list.innerHTML = options
      .map((p, i) => `<li role="option" data-i="${i}" class="${i === active ? 'active' : ''}"><strong>${esc(chipLabel(data, p))}</strong> <span class="muted small">${esc(detail(data, p))}</span></li>`)
      .join('');
    list.hidden = options.length === 0;
    input.setAttribute('aria-expanded', String(!list.hidden));
  }

  function show() {
    options = suggest(data, input.value, { places, exclude: current });
    // A real code the data doesn't list can still be typed in full.
    const typed = input.value.trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(typed) && !data.airports[typed] && !current.includes(typed)) options.push(typed);
    active = 0;
    renderList();
  }

  function set(next) {
    current = next;
    renderChips();
    onChange([...current]);
  }

  function add(p) {
    if (!current.includes(p)) set(max === 1 ? [p] : [...current, p]);
    input.value = '';
    close();
  }

  input.addEventListener('input', show);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!options.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
      renderList();
    } else if (e.key === 'Enter') {
      // Never submit the form from here: Enter picks, or does nothing.
      if (input.value.trim()) e.preventDefault();
      if (options[active]) add(options[active]);
    } else if (e.key === 'Backspace' && input.value === '' && current.length) {
      set(current.slice(0, -1));
    } else if (e.key === 'Escape') {
      close();
    }
  });
  // pointerdown, not click: the input's blur would close the list before a click lands.
  list.addEventListener('pointerdown', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    add(options[Number(li.dataset.i)]);
  });
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) set(current.filter((_, i) => i !== Number(b.dataset.i)));
  });
  input.addEventListener('blur', close);
  renderChips();

  return {
    get value() {
      return [...current];
    },
    add,
  };
}
