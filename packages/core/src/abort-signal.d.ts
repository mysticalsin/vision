// Core's production tsconfig has no DOM or Node types. ParseContext carries an AbortSignal, which
// exists on Workers, Node 22+, Deno and browsers. Deliberately small; real signatures apply
// wherever core is compiled with a platform lib. Excluded from tsconfig.test.json, where
// @types/node declares AbortSignal itself.
declare class AbortSignal {
  readonly aborted: boolean;
}
