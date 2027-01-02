/** A value as it is: Svelte only looks inside plain objects and arrays. */
class Held<T> {
  constructor(readonly value: T) {}
}

/**
 * A `$state` record whose values are kept as they are: reading a key follows
 * that key alone, as with any, but what is in it isn't reactive. For values
 * replaced on every change and read whole, such as a thread's messages,
 * where a proxy on every one of thousands makes each read many times slower.
 */
export function rawRecord<T>(from: Record<string, T> = {}): Record<string, T> {
  const held = $state<Record<string, Held<T>>>({});
  for (const [key, value] of Object.entries(from)) held[key] = new Held(value);
  const open = (value: unknown) => (value instanceof Held ? (value as Held<T>).value : value);
  return new Proxy(held as unknown as Record<string, T>, {
    get: (target, key) => open(Reflect.get(target, key)),
    set: (target, key, value: T) => Reflect.set(target, key, new Held(value)),
    getOwnPropertyDescriptor: (target, key) => {
      const own = Reflect.getOwnPropertyDescriptor(target, key);
      return own && { ...own, value: open(own.value) };
    },
  });
}
