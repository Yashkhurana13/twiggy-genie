import type { GenieEvent } from '@/genie/events';
import { rupees } from '@/lib/chat-client';

export type Confirmation = Extract<GenieEvent, { type: 'preview' }>;
export function ConfirmationNotice({ event }: { event: Confirmation }) {
  const { preview, stage } = event;
  if (!preview.needs_acknowledgement && stage !== 'second') return null;
  const reasons = [
    ...(preview.reasons.includes('ABOVE_2000') ? ['₹2,000'] : []),
    ...(preview.reasons.includes('ABOVE_BUDGET') ? ['your usual budget'] : []),
  ];
  return <div className="preview-warning">
    {reasons.length > 0 && <p>This order is above {reasons.join(' and ')}.</p>}
    <p>{stage === 'second' ? 'Tap the button to confirm. A spoken yes won’t place this order.' : 'We’ll ask you to confirm the total once more.'}</p>
  </div>;
}
export function ConfirmationActions({ event, disabled, onAction }: {
  event: Confirmation;
  disabled: boolean;
  onAction: (action: 'confirm' | 'reject', bill: string) => void;
}) {
  return <div className="preview-actions">
    <button type="button" className="button primary" disabled={disabled} onClick={() => onAction('confirm', event.bill)}>
      {event.stage === 'second' ? `Yes, order for ${rupees(event.preview.total)}` : 'Confirm order'}
    </button>
    <button type="button" className="button secondary" disabled={disabled} aria-label="Cancel preview" onClick={() => onAction('reject', event.bill)}>Cancel</button>
  </div>;
}
