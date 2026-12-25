import type { OrderOut } from '@/core/schemas';
import styles from './order-progress.module.css';
import { Icon, type IconName } from './icons';
const steps = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
const icons: IconName[] = ['receipt', 'check', 'chef-hat', 'scooter', 'home'];
const labels = ['Placed', 'Accepted', 'Preparing', 'On the way', 'Delivered'];
export const orderHeading: Record<OrderOut['status'], string> = {
  PLACED: 'Your order has been placed', ACCEPTED: 'The restaurant has accepted your order', PREPARING: 'Your food is being prepared', OUT_FOR_DELIVERY: 'Your food is on the way', DELIVERED: 'Your food has been delivered', CANCELLED: 'Your order was cancelled',
};
export default function OrderProgress({ order }: { order: Pick<OrderOut, 'status' | 'timeline'> }) {
  const current = order.status === 'CANCELLED' ? -1 : steps.indexOf(order.status);
  return <div className={styles.progress}><ol aria-label="Order progress">{steps.map((status, index) => {
    const time = order.timeline.find(step => step.status === status)?.at;
    const complete = index < current || (order.status === 'DELIVERED' && index === current) || (order.status === 'CANCELLED' && Boolean(time));
    return <li key={status} aria-label={`${labels[index]}, ${complete ? 'completed' : index === current ? 'current step' : 'upcoming'}`} aria-current={index === current ? 'step' : undefined} className={complete ? styles.complete : undefined}>
      <span className={styles.dot} aria-hidden="true"><Icon name={icons[index]} /></span><span>{labels[index]}</span>
      {complete && time && <time dateTime={time}>{new Date(time).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase()}</time>}
    </li>;
  })}</ol><p className={styles.note}>Tracking runs faster than real time in this preview.</p></div>;
}
