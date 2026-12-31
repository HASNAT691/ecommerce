document.addEventListener('submit', event => {
  const message = event.target.dataset.confirm;
  if (message && !window.confirm(message)) event.preventDefault();
});

function renderSubcategories(container, values, selected = []) {
  container.replaceChildren();
  for (const value of values) {
    const label = document.createElement('label');
    label.className = 'form-check form-check-inline mb-2 fw-bold';
    const radio = document.createElement('input');
    radio.className = 'form-check-input';
    radio.type = 'radio';
    radio.name = 'subcategories';
    radio.value = value;
    radio.required = true;
    radio.checked = selected.includes(value);
    label.append(radio, value);
    container.append(label);
  }
}
