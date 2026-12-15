// The only Node API the tests use (avoids a @types/node dependency).
declare module 'node:fs' {
  export function readFileSync(path: URL): Uint8Array;
}
