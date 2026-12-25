import { vi } from 'vitest';

// jsdom does not implement the native dialog methods or Escape's cancel event.
export function installDialogSupport() {
  if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function () {};
  if (!HTMLDialogElement.prototype.close) HTMLDialogElement.prototype.close = function () {};
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); });
}
