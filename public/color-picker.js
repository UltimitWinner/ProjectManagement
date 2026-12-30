const resistorColors = [
  ['Black', '#000000'], ['Brown', '#8b4513'], ['Red', '#cc0000'], ['Orange', '#ed7d00'], ['Yellow', '#f2c200'],
  ['Green', '#2e8b57'], ['Blue', '#1565c0'], ['Violet', '#8000b3'], ['Gray', '#808080'], ['White', '#ffffff']
];

function blend(first, second, amount) {
  const a = [1, 3, 5].map(offset => parseInt(first.slice(offset, offset + 2), 16));
  const b = [1, 3, 5].map(offset => parseInt(second.slice(offset, offset + 2), 16));
  return `#${a.map((value, index) => Math.round(value + (b[index] - value) * amount).toString(16).padStart(2, '0')).join('')}`;
}

export function siteColorSwatches() {
  const ratios = [.55, .4, .25, .12, 0, .12, .24, .36, .48, .6];
  return resistorColors.flatMap(([name, base]) => {
    const colors = name === 'Black'
      ? ['#000000', '#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777', '#888888', '#999999']
      : name === 'White'
        ? ['#666666', '#777777', '#888888', '#999999', '#aaaaaa', '#bbbbbb', '#cccccc', '#dddddd', '#eeeeee', '#ffffff']
        : ratios.map((ratio, index) => index < 5 ? blend(base, '#000000', ratio) : blend(base, '#ffffff', ratio));
    return colors.map((color, index) => ({ name, color, shade: index + 1 }));
  });
}

export function renderSiteColorSwatches(container, attribute = 'data-color-choice') {
  if (!container) return;
  container.replaceChildren(...siteColorSwatches().map(({ name, color, shade }) => {
    const swatch = document.createElement('button');
    swatch.type = 'button'; swatch.className = 'site-color-swatch'; swatch.style.backgroundColor = color;
    swatch.setAttribute(attribute, color); swatch.title = `${name} shade ${shade} (${color})`;
    swatch.setAttribute('aria-label', `${name} shade ${shade}, ${color}`);
    return swatch;
  }));
}

export function setupSiteColorPickers() {
  document.querySelectorAll('[data-site-color-picker]').forEach(root => {
    const input = root.querySelector('[data-color-value]'), trigger = root.querySelector('[data-color-toggle]'), panel = root.querySelector('[data-color-palette]');
    if (!input || !trigger || !panel || root.dataset.colorPickerReady) return;
    root.dataset.colorPickerReady = 'true';
    renderSiteColorSwatches(panel);
    trigger.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
      trigger.setAttribute('aria-expanded', String(!panel.hidden));
    });
    panel.addEventListener('click', event => {
      const swatch = event.target.closest('[data-color-choice]');
      if (!swatch) return;
      input.value = swatch.dataset.colorChoice;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      panel.hidden = true; trigger.setAttribute('aria-expanded', 'false');
    });
    document.addEventListener('pointerdown', event => {
      if (root.contains(event.target)) return;
      panel.hidden = true; trigger.setAttribute('aria-expanded', 'false');
    });
  });
}
