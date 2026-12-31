(() => {
  const byId = id => document.getElementById(id);
  const form = byId('checkoutForm');
  const button = byId('placeOrderBtn');
  const receipt = byId('screenshot');
  const feedback = byId('checkoutFeedback');
  const inputs = Array.from(form.querySelectorAll('.form-control:not([readonly])'));
  const money = value => 'PKR ' + Number(value).toFixed(2);
  let submitting = false;
  let attempted = false;

  function sync() {
    const delivery = form.querySelector('[name="deliveryMethod"]:checked');
    const easy = byId('easypaisaRadio').checked;
    const fee = Number(delivery.dataset.fee);
    const total = money(Number(form.dataset.subtotal) + fee);
    byId('deliveryMethodSummary').textContent = delivery.value;
    byId('shippingFeeSummary').textContent = fee ? 'PKR ' + fee : 'FREE';
    byId('totalSummary').textContent = total;
    byId('transferAmount').textContent = total;
    byId('paymentSummary').textContent = easy ? 'EasyPaisa · Receipt required' : 'Cash on delivery';
    byId('easypaisaDetails').hidden = !easy;
    receipt.disabled = !easy;
    receipt.required = easy;
    if (!easy) receipt.value = '';
  }

  function messageFor(input) {
    if (input.disabled) return '';
    if (input === receipt) {
      const file = receipt.files[0];
      if (!file) return 'Attach your EasyPaisa payment screenshot.';
      if (!['image/jpeg','image/png','image/webp'].includes(file.type) || !file.size)
        return 'Choose a JPEG, PNG or WebP image.';
      if (file.size > 5 * 1024 * 1024) return 'Choose an image up to 5 MB.';
      return '';
    }
    const value = input.value.trim();
    if (input.required && !value) return 'Enter your ' + input.labels[0].textContent.toLowerCase() + '.';
    if (input.id === 'phone' && !/^[+\d][\d ()-]{6,24}$/.test(value))
      return 'Enter a phone number such as 0300 1234567.';
    if (input.value.length > input.maxLength) return 'Use at most ' + input.maxLength + ' characters.';
    return '';
  }

  function validate(input) {
    const message = messageFor(input);
    byId(input.id + 'Error').textContent = message;
    input.classList.toggle('is-invalid', !!message);
    input.setAttribute('aria-invalid', String(!!message));
    return !!message;
  }

  function showError(message, status) {
    byId('checkoutMessage').textContent = message;
    byId('reviewCart').hidden = status !== 409;
    byId('reviewOrders').hidden = status !== 409 && status !== 0 && status < 500;
    byId('signInAgain').hidden = status !== 401 && status !== 403;
    feedback.hidden = false;
    feedback.focus();
  }

  function refresh(event) {
    feedback.hidden = true;
    sync();
    if (attempted && inputs.includes(event.target)) validate(event.target);
    if (event.target.name === 'paymentMethod') validate(receipt);
  }
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
    else sync();
  });
  sync();

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitting) return;
    attempted = true;
    sync();
    feedback.hidden = true;
    const invalid = inputs.filter(validate);
    if (invalid.length) {
      invalid[0].focus();
      invalid[0].scrollIntoView({block:'center'});
      return;
    }

    const body = new FormData(form);
    submitting = true;
    button.disabled = true;
    button.textContent = 'Placing order…';
    form.setAttribute('aria-busy', 'true');
    const controls = Array.from(form.querySelectorAll('input:enabled'));
    controls.forEach(input => { input.disabled = true; });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const result = await fetch('/checkout', {
        method: 'POST', body, signal: controller.signal, headers: { Accept: 'application/json' }
      });
      const data = await result.json();
      if (!result.ok) {
        if (result.status === 400 && body.has('screenshot') && /image|upload|screenshot/i.test(data.error)) {
          receipt.value = '';
          validate(receipt);
        }
        showError(data.error || 'Please review your order and try again.', result.status);
        return;
      }
      if (!data.success || !data.readableOrderId) throw new Error('Missing order confirmation');
      byId('placedOrderId').textContent = data.readableOrderId;
      byId('trackPlacedOrder').href = '/track-order#' + encodeURIComponent(data.readableOrderId);
      byId('orderResult').textContent = data.paymentMethod === 'COD'
        ? 'Pay ' + money(data.total) + ' when your parcel arrives.'
        : 'Your EasyPaisa payment of ' + money(data.total) + ' is pending receipt review.';
      document.querySelectorAll('#cartCount, #mobileCartCount').forEach(badge => badge.textContent = '0');
      form.hidden = true;
      byId('orderReceived').hidden = false;
      byId('orderReceived').focus();
    } catch {
      showError('We couldn’t confirm the result. Check your orders before trying again.', 0);
    } finally {
      clearTimeout(timer);
      if (!form.hidden) {
        submitting = false;
        controls.forEach(input => { input.disabled = false; });
        button.disabled = false;
        button.textContent = 'Place Order';
        form.removeAttribute('aria-busy');
      }
    }
  });
})();
