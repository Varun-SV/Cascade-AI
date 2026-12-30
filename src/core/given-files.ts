/**
 * Where a run finds what the user gave it, in its workspace: whoever puts a file there, and whoever has to
 * know that it is the user's own (the website preview, before a page may send it anywhere), goes by this.
 */
export const GIVEN_DIRS = {
  /** Images pasted or uploaded with a message (attached-images.ts). */
  images: '.cascade/inputs',
  /** Documents (cloud/server/src/sandbox-offer.ts). */
  documents: 'attached',
} as const;

/** Whether the file at this path, from the workspace's root, came from the user. */
export const isGiven = (path: string): boolean => Object.values(GIVEN_DIRS).some((dir) => path.replace(/^\.\//, '').startsWith(`${dir}/`));
