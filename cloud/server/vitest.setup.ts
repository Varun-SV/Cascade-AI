/**
 * No test asks another machine for anything. A run fetches the current benchmarks and prices in the
 * background: they came in after a test was over, and were saved to the folder it was just removing.
 */
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname) ? real(input, init) : Promise.reject(new TypeError(`fetch failed: ${hostname} is not asked in tests`));
};
