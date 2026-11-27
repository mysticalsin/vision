// Core's production tsconfig has no DOM or Node types. These are the only platform
// globals core relies on: Web Crypto, TextEncoder and URL, present on Workers, Node 22+, Deno and
// browsers. Deliberately loose; real signatures apply wherever core is compiled with a platform lib.
// Excluded from tsconfig.test.json, where @types/node declares them itself.
declare const crypto: {
  getRandomValues<T extends ArrayBufferView>(array: T): T;
  readonly subtle: {
    importKey(
      format: 'raw',
      keyData: Uint8Array | ArrayBuffer,
      algorithm: { name: string; hash?: string },
      extractable: boolean,
      usages: string[],
    ): Promise<unknown>;
    encrypt(
      algorithm: { name: string; iv: Uint8Array },
      key: unknown,
      data: Uint8Array,
    ): Promise<ArrayBuffer>;
    decrypt(
      algorithm: { name: string; iv: Uint8Array },
      key: unknown,
      data: Uint8Array,
    ): Promise<ArrayBuffer>;
    sign(algorithm: string, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
    digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
    deriveBits(
      algorithm: { name: string; hash?: string; salt?: Uint8Array; iterations?: number },
      key: unknown,
      length: number,
    ): Promise<ArrayBuffer>;
  };
};

declare class TextEncoder {
  encode(input?: string): Uint8Array;
}

declare class TextDecoder {
  constructor(label?: string, options?: { fatal?: boolean; ignoreBOM?: boolean });
  decode(input?: Uint8Array): string;
}

declare class URL {
  constructor(input: string, base?: string);
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly origin: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly href: string;
}
