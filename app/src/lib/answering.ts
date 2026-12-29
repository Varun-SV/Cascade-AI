import { useReducer } from 'react';

/** By question, as the store holds it: another one, or the same asked anew, is another. */
const given = new WeakMap<object, unknown>();

/**
 * What the person has put into a question so far. It stays while the question is not answered, also when
 * that moves from the chat to the corner and back, which is another place on the screen each time.
 */
export function useAnswer<T extends object>(question: object, first: T): [T, (some: Partial<T>) => void] {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const now = (): T => (given.get(question) as T | undefined) ?? first;
  return [now(), (some) => { given.set(question, { ...now(), ...some }); draw(); }];
}
