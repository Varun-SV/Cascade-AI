const ids = new WeakMap<object, number>();
let last = 0;
/** A number for each sandbox, as a key for what shows it: nothing of one chat's may stay when another's cannot be shown. */
export const idOf = (sandbox: object): number => { const id = ids.get(sandbox) ?? ++last; ids.set(sandbox, id); return id; };
