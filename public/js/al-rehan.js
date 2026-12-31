(() => {
  const root = document.documentElement;
  for (const trigger of document.querySelectorAll('[data-open]')) {
    const popup = document.getElementById(trigger.dataset.open);
    trigger.addEventListener('click', () => {
      popup.showModal();
      root.classList.add('ar-locked');
    });
    popup.querySelector('[data-close]').addEventListener('click', () => popup.close());
    popup.addEventListener('click', event => {
      const b = popup.getBoundingClientRect();
      if (event.target === popup && (event.clientX < b.left || event.clientX > b.right ||
          event.clientY < b.top || event.clientY > b.bottom)) popup.close();
    });
    popup.addEventListener('close', () => root.classList.remove('ar-locked'));
  }
  document.querySelectorAll('.ar-navitem').forEach(item => {
    item.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        item.querySelector('a').focus();
        item.classList.add('ar-dismissed');
      }
    });
    item.addEventListener('focusout', e => {
      if (!item.contains(e.relatedTarget)) item.classList.remove('ar-dismissed');
    });
    item.addEventListener('pointerleave', () => item.classList.remove('ar-dismissed'));
  });
  document.addEventListener('error', event => {
    const img = event.target;
    if (img instanceof HTMLImageElement && img.closest('[data-catalog]') && !img.dataset.fallback) {
      img.dataset.fallback = 'true';
      img.src = '/images/no-product.svg';
    }
  }, true);
})();

const filters = document.getElementById('catalogFilters');
filters?.addEventListener('change', event => {
  if (event.target.name === 'category') filters.querySelector('[name="subcategory"]')?.remove();
  filters.requestSubmit();
});

const feedback = document.querySelector('.ar-feedback');
let hideMessage;
function reportCart(message) {
  clearTimeout(hideMessage);
  feedback.textContent = message;
  feedback.hidden = false;
  hideMessage = setTimeout(() => { feedback.hidden = true; }, 3600);
}
const grid = document.querySelector('[data-catalog]');
grid?.addEventListener('click', async event => {
  const button = event.target.closest('[data-add-id]');
  if (!button || grid.hasAttribute('aria-busy')) return;
  grid.setAttribute('aria-busy', 'true');
  button.disabled = true;
  try {
    const response = await fetch('/add-to-cart', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: button.dataset.addId })
    });
    const data = await response.json();
    if (!response.ok) {
      if (data.chooseSize) location.assign('/product/' + encodeURIComponent(button.dataset.addId));
      else reportCart(data.error || 'Please check availability.');
      return;
    }
    document.querySelectorAll('#cartCount, #mobileCartCount').forEach(badge => badge.textContent = data.cartCount);
    reportCart('Added to your bag');
  } catch {
    reportCart('Could not update your bag. Please try again.');
  } finally {
    grid.removeAttribute('aria-busy');
    button.disabled = false;
  }
});
