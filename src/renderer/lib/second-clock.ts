import { createSubscriber } from 'svelte/reactivity';

const eachSecond = createSubscriber((update) => {
  const timer = setInterval(update, 1000);
  return () => clearInterval(timer);
});

/** The time now, for a count of seconds on screen: what reads it is drawn
 *  again each second. The timer runs only while something does. */
export function clockNow(): number {
  eachSecond();
  return Date.now();
}
